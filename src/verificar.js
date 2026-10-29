const { pool } = require('./db');
const { firmar } = require('./firma');

const GRACIA = parseInt(process.env.DIAS_GRACIA ?? '5', 10);
const HORAS_OFFLINE = parseInt(process.env.HORAS_OFFLINE ?? '72', 10);

const MENSAJES = {
  OK: 'Licencia verificada.',
  EQUIPO_REGISTRADO: 'Equipo registrado y autorizado.',
  TOKEN_INVALIDO: 'Licencia no válida.',
  SUSPENDIDA: 'La licencia está suspendida. Comuníquese con soporte.',
  VENCIDA: 'La licencia está vencida por falta de pago. Comuníquese con soporte.',
  LIMITE_EQUIPOS: 'Se alcanzó el máximo de equipos autorizados para esta licencia.',
};

const SQL_CLIENTE = `
  SELECT id_cliente, nombre_tienda, limite_equipos, estado,
         fecha_corte::text AS fecha_corte,
         ((fecha_corte + $2::int) >= (now() AT TIME ZONE 'America/Bogota')::date) AS vigente,
         (fecha_corte - (now() AT TIME ZONE 'America/Bogota')::date) AS dias_para_corte
    FROM clientes
   WHERE token_licencia = $1
     FOR UPDATE`;   // bloquea la fila: dos PCs nuevas a la vez no pueden pasarse del limite

async function verificar({ token, hardwareId, nombreEquipo, nonce, ip }) {
  const db = await pool.connect();
  let codigo = 'TOKEN_INVALIDO';
  let c = null;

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
      }
    }
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    db.release();
  }

  // Historial (no bloquea la respuesta)
  pool
    .query(
      'INSERT INTO log_verificaciones (id_cliente, token_parcial, hardware_id, codigo, ip) VALUES ($1,$2,$3,$4,$5)',
      [c ? c.id_cliente : null, token.slice(0, 8), hardwareId, codigo, ip || null]
    )
    .catch(() => {});

  const autorizado = codigo === 'OK' || codigo === 'EQUIPO_REGISTRADO';
  if (!autorizado) {
    return { status: 403, body: { autorizado: false, codigo, mensaje: MENSAJES[codigo] } };
  }

  // Respuesta FIRMADA: la app solo debe confiar en lo que venga firmado.
  const ahora = Date.now();
  const finVigencia =
    new Date(`${c.fecha_corte}T23:59:59-05:00`).getTime() + GRACIA * 86400000;
  const validoHasta = Math.min(ahora + HORAS_OFFLINE * 3600000, finVigencia);

  const { payload, firma } = firmar({
    hardware_id: hardwareId,
    nonce: nonce || null,
    nombre_tienda: c.nombre_tienda,
    fecha_corte: c.fecha_corte,
    dias_para_corte: c.dias_para_corte,        // negativo = ya paso la fecha (en gracia)
    emitido: new Date(ahora).toISOString(),
    valido_hasta: new Date(validoHasta).toISOString(), // hasta cuando puede trabajar sin internet
  });

  return {
    status: 200,
    body: { autorizado: true, codigo, mensaje: MENSAJES[codigo], payload, firma },
  };
}

module.exports = { verificar };
