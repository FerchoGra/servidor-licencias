const { pool } = require('./db');
const { firmar } = require('./firma');

const GRACIA = parseInt(process.env.DIAS_GRACIA ?? '5', 10);
// Minutos sin latido tras los cuales una sesion deja de contar para el limite
const SESION_INACTIVA_MIN = parseInt(process.env.SESION_INACTIVA_MIN ?? '10', 10);

// Valores enviados al programa para licencias vitalicias (ver comentario en verificar())
const FECHA_LEJANA = '2099-12-31';
const DIAS_LEJANOS = 36500;

const MENSAJES = {
  OK: 'Licencia verificada.',
  EQUIPO_REGISTRADO: 'Equipo registrado y autorizado.',
  TOKEN_INVALIDO: 'Licencia no válida.',
  SUSPENDIDA: 'La licencia está suspendida. Comuníquese con soporte.',
  VENCIDA: 'La licencia está vencida por falta de pago. Comuníquese con soporte.',
  LIMITE_EQUIPOS: 'Se alcanzó el máximo de equipos autorizados para esta licencia.',
  // Mensajes neutros a proposito: el cliente no debe saber quien ocupa los cupos
  LIMITE_SESIONES: 'No es posible iniciar sesión en este momento. Intente de nuevo en unos minutos.',
  SESION_CERRADA: 'La sesión fue cerrada. Inicie sesión de nuevo.',
};

// Codigos que NO invalidan la licencia: la licencia esta bien, solo se rechaza la accion de sesion
const CODIGOS_SESION = ['LIMITE_SESIONES', 'SESION_CERRADA'];

const SQL_CLIENTE = `
  SELECT id_cliente, nombre_tienda, limite_equipos, limite_sesiones, estado, tipo, dias_offline,
         fecha_corte::text AS fecha_corte,
         (tipo = 'VITALICIA' OR (fecha_corte + $2::int) >= (now() AT TIME ZONE 'America/Bogota')::date) AS vigente,
         (fecha_corte - (now() AT TIME ZONE 'America/Bogota')::date) AS dias_para_corte
    FROM clientes
   WHERE token_licencia = $1
     FOR UPDATE`;   // bloquea la fila: dos PCs nuevas a la vez no pueden pasarse del limite

// ---------------------------------------------------------------------------------------
// Control de sesiones simultaneas. Se ejecuta DENTRO de la transaccion de verificar(), con la
// fila del cliente ya bloqueada (FOR UPDATE): dos logins a la vez no pueden pasarse del limite.
//   s = { accion: 'abrir',  sesion: {sesion_id, usuario, rol, origen, iniciada} }
//     | { accion: 'latido', activas: [ {sesion_id, ...}, ... ] }   (todas las del servidor-almacen)
//     | { accion: 'cerrar', sesion_id }
// Devuelve { codigo, cerrar }: codigo = 'LIMITE_SESIONES' | 'SESION_CERRADA' | null;
// cerrar = sesiones que el dueño (o el exceso de cupo) cerro y que el almacen debe expulsar.
// ---------------------------------------------------------------------------------------
const SQL_ACTIVAS = `cerrada_en IS NULL AND ultimo_latido > now() - make_interval(mins => $2::int)`;

async function contarActivas(db, idCliente, excluirSesionId = null) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM sesiones
      WHERE id_cliente = $1 AND ${SQL_ACTIVAS} AND ($3::text IS NULL OR sesion_id <> $3::text)`,
    [idCliente, SESION_INACTIVA_MIN, excluirSesionId]
  );
  return rows[0].n;
}

async function guardarSesionActiva(db, idCliente, hardwareId, d) {
  // Crea la sesion o la reactiva/renueva (conserva registrada_en si ya existia)
  await db.query(
    `INSERT INTO sesiones (id_cliente, sesion_id, hardware_id, usuario, rol, origen, iniciada)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id_cliente, sesion_id) DO UPDATE
        SET ultimo_latido = now(), cerrada_en = NULL, cerrada_por = NULL,
            hardware_id = EXCLUDED.hardware_id, usuario = EXCLUDED.usuario,
            rol = EXCLUDED.rol, origen = EXCLUDED.origen`,
    [idCliente, d.sesion_id, hardwareId, d.usuario, d.rol, d.origen, d.iniciada]
  );
}

async function procesarSesiones(db, c, hardwareId, s) {
  const r = { codigo: null, cerrar: [], ok_log: null };
  if (!s) return r;

  if (s.accion === 'abrir') {
    const d = s.sesion;
    const { rows: ex } = await db.query(
      'SELECT cerrada_en, cerrada_por FROM sesiones WHERE id_cliente = $1 AND sesion_id = $2',
      [c.id_cliente, d.sesion_id]
    );
    // Cerrada por el dueño o por exceso de cupo: no se puede reabrir con el mismo id
    if (ex.length && ex[0].cerrada_en && ['DUENO', 'EXCESO'].includes(ex[0].cerrada_por)) {
      r.codigo = 'SESION_CERRADA';
      return r;
    }
    if ((await contarActivas(db, c.id_cliente, d.sesion_id)) >= c.limite_sesiones) {
      r.codigo = 'LIMITE_SESIONES';
      return r;
    }
    await guardarSesionActiva(db, c.id_cliente, hardwareId, d);
    r.ok_log = 'SESION_ABIERTA';
    return r;
  }

  if (s.accion === 'cerrar') {
    await db.query(
      `UPDATE sesiones SET cerrada_en = now(), cerrada_por = 'USUARIO'
        WHERE id_cliente = $1 AND sesion_id = $2 AND cerrada_en IS NULL`,
      [c.id_cliente, s.sesion_id]
    );
    return r;
  }

  if (s.accion === 'latido') {
    const lista = s.activas;
    const ids = lista.map((x) => x.sesion_id);

    // 1) Sesiones que el dueño (o el exceso de cupo) ya cerro y que el almacen aun reporta
    const { rows: cerradas } = await db.query(
      `SELECT sesion_id FROM sesiones
        WHERE id_cliente = $1 AND sesion_id = ANY($2::text[])
          AND cerrada_en IS NOT NULL AND cerrada_por IN ('DUENO','EXCESO')`,
      [c.id_cliente, ids]
    );
    r.cerrar = cerradas.map((x) => x.sesion_id);
    const expulsadas = new Set(r.cerrar);

    // 2) Sesiones de ESTE equipo que el almacen ya no reporta (cerro sesion o quedo inactiva):
    //    se liberan. La ventana de 60 s evita cerrar una sesion recien abierta cuando el
    //    latido se armo un instante antes de que ella existiera.
    await db.query(
      `UPDATE sesiones SET cerrada_en = now(), cerrada_por = 'ALMACEN'
        WHERE id_cliente = $1 AND hardware_id = $2 AND cerrada_en IS NULL
          AND NOT (sesion_id = ANY($3::text[]))
          AND registrada_en < now() - interval '60 seconds'`,
      [c.id_cliente, hardwareId, ids]
    );

    // 3) Renovar las activas y registrar las que el panel no conocia (por ejemplo, un login hecho
    //    mientras no habia internet). Las mas antiguas tienen prioridad sobre los cupos.
    let n = await contarActivas(db, c.id_cliente);
    const ordenadas = lista
      .filter((d) => !expulsadas.has(d.sesion_id))
      .sort((a, b) => Date.parse(a.iniciada) - Date.parse(b.iniciada));

    for (const d of ordenadas) {
      const { rows: ex } = await db.query(
        `SELECT (cerrada_en IS NULL AND ultimo_latido > now() - make_interval(mins => $3::int)) AS activa
           FROM sesiones WHERE id_cliente = $1 AND sesion_id = $2`,
        [c.id_cliente, d.sesion_id, SESION_INACTIVA_MIN]
      );
      if (ex.length && ex[0].activa) {
        await db.query(
          `UPDATE sesiones SET ultimo_latido = now(), usuario = $3, rol = $4, origen = $5
            WHERE id_cliente = $1 AND sesion_id = $2`,
          [c.id_cliente, d.sesion_id, d.usuario, d.rol, d.origen]
        );
        continue;
      }
      // Desconocida o vencida: necesita cupo
      if (n >= c.limite_sesiones) {
        await db.query(
          `INSERT INTO sesiones (id_cliente, sesion_id, hardware_id, usuario, rol, origen, iniciada,
                                 cerrada_en, cerrada_por)
           VALUES ($1,$2,$3,$4,$5,$6,$7, now(), 'EXCESO')
           ON CONFLICT (id_cliente, sesion_id) DO UPDATE SET cerrada_en = now(), cerrada_por = 'EXCESO'`,
          [c.id_cliente, d.sesion_id, hardwareId, d.usuario, d.rol, d.origen, d.iniciada]
        );
        r.cerrar.push(d.sesion_id);
        continue;
      }
      await guardarSesionActiva(db, c.id_cliente, hardwareId, d);
      n++;
    }
  }
  return r;
}

async function verificar({ token, hardwareId, nombreEquipo, nonce, ip, sesion }) {
  const db = await pool.connect();
  let codigo = 'TOKEN_INVALIDO';
  let c = null;
  let extra = { codigo: null, cerrar: [], ok_log: null };

  try {
    await db.query('BEGIN');
    const { rows } = await db.query(SQL_CLIENTE, [token, GRACIA]);
    c = rows[0] || null;

    if (c) {
      if (c.estado !== 'ACTIVO') {
        codigo = 'SUSPENDIDA';
      } else if (!c.vigente) {
        codigo = 'VENCIDA';
      } else {
        const existente = await db.query(
          'SELECT id FROM equipos WHERE id_cliente = $1 AND hardware_id = $2',
          [c.id_cliente, hardwareId]
        );
        if (existente.rowCount > 0) {
          // Equipo ya registrado: acceso permitido
          await db.query(
            'UPDATE equipos SET ultima_vez = now(), nombre_equipo = COALESCE($2, nombre_equipo) WHERE id = $1',
            [existente.rows[0].id, nombreEquipo]
          );
          codigo = 'OK';
        } else {
          // Equipo nuevo: solo se registra si queda espacio
          const { rows: cuenta } = await db.query(
            'SELECT count(*)::int AS n FROM equipos WHERE id_cliente = $1',
            [c.id_cliente]
          );
          if (cuenta[0].n < c.limite_equipos) {
            await db.query(
              'INSERT INTO equipos (id_cliente, hardware_id, nombre_equipo) VALUES ($1, $2, $3)',
              [c.id_cliente, hardwareId, nombreEquipo]
            );
            codigo = 'EQUIPO_REGISTRADO';
          } else {
            codigo = 'LIMITE_EQUIPOS';
          }
        }

        // Licencia y equipo en regla: aplicar (si se pidio) la accion de sesion
        if (codigo === 'OK' || codigo === 'EQUIPO_REGISTRADO') {
          extra = await procesarSesiones(db, c, hardwareId, sesion);
        }
      }
    }
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }

  const licenciaOk = codigo === 'OK' || codigo === 'EQUIPO_REGISTRADO';
  const codigoSesion = licenciaOk ? extra.codigo : null;   // LIMITE_SESIONES | SESION_CERRADA | null

  // Historial (no bloquea la respuesta). Los latidos y cierres correctos NO se registran
  // (serian una fila por minuto por equipo); si se registran los inicios de sesion y los rechazos.
  const esLatidoOCierre = sesion && (sesion.accion === 'latido' || sesion.accion === 'cerrar');
  const codigoLog = codigoSesion || extra.ok_log || codigo;
  if (!(esLatidoOCierre && licenciaOk && !codigoSesion)) {
    pool
      .query(
        'INSERT INTO log_verificaciones (id_cliente, token_parcial, hardware_id, codigo, ip) VALUES ($1,$2,$3,$4,$5)',
        [c ? c.id_cliente : null, token.slice(0, 8), hardwareId, codigoLog, ip || null]
      )
      .catch(() => {});
  }

  if (!licenciaOk) {
    return { status: 403, body: { autorizado: false, codigo, mensaje: MENSAJES[codigo] } };
  }
  if (codigoSesion) {
    // La licencia esta bien; solo se rechaza la accion de sesion (el almacen NO debe borrar su cache)
    return {
      status: 409,
      body: { autorizado: false, licencia_valida: true, codigo: codigoSesion, mensaje: MENSAJES[codigoSesion] },
    };
  }

  // Respuesta FIRMADA: la app solo debe confiar en lo que venga firmado.
  // valido_hasta = ahora + dias_offline del cliente (se fija en el panel y se renueva en cada
  // verificacion o latido correcto, o sea: cuenta desde la ultima conexion).
  //  * CUOTA: ademas nunca pasa del fin de la cuota + gracia (como antes).
  //  * VITALICIA: la fecha de corte no interviene.
  const ahora = Date.now();
  const vitalicia = c.tipo === 'VITALICIA';
  let validoHasta = ahora + c.dias_offline * 86400000;
  if (!vitalicia) {
    const finVigencia = new Date(`${c.fecha_corte}T23:59:59-05:00`).getTime() + GRACIA * 86400000;
    validoHasta = Math.min(validoHasta, finVigencia);
  }

  const datos = {
    hardware_id: hardwareId,
    nonce: nonce || null,
    nombre_tienda: c.nombre_tienda,
    tipo: c.tipo,
    dias_offline: c.dias_offline,
    // Compatibilidad: los programas ya instalados leen fecha_corte como texto. Para una vitalicia se
    // envia una fecha lejana, asi no muestran avisos de cuota. No se usa para decidir nada.
    fecha_corte: vitalicia ? FECHA_LEJANA : c.fecha_corte,
    dias_para_corte: vitalicia ? DIAS_LEJANOS : c.dias_para_corte,  // negativo = ya paso la fecha (en gracia)
    limite_sesiones: c.limite_sesiones,        // maximo de usuarios conectados a la vez
    emitido: new Date(ahora).toISOString(),
    valido_hasta: new Date(validoHasta).toISOString(), // hasta cuando puede trabajar sin internet
  };
  if (sesion) {
    datos.accion_sesion = sesion.accion;
    if (sesion.accion === 'abrir') datos.sesion_id = sesion.sesion.sesion_id;
    if (sesion.accion === 'cerrar') datos.sesion_id = sesion.sesion_id;
    if (sesion.accion === 'latido') datos.cerrar_sesiones = extra.cerrar;  // sesiones a expulsar
  }
  const { payload, firma } = firmar(datos);

  return {
    status: 200,
    body: { autorizado: true, codigo, mensaje: MENSAJES[codigo], payload, firma },
  };
}

module.exports = { verificar, CODIGOS_SESION };
