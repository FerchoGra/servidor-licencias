const express = require('express');
const crypto = require('crypto');
const path = require('path');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const { pool } = require('./db');
const { emitirCodigo } = require('./codigo_recuperacion');

const router = express.Router();
const PROD = process.env.NODE_ENV === 'production';
const GRACIA = parseInt(process.env.DIAS_GRACIA ?? '5', 10);
const COOKIE = 'admin_sesion';
const HOY = "(now() AT TIME ZONE 'America/Bogota')::date";
const SESION_INACTIVA_MIN = parseInt(process.env.SESION_INACTIVA_MIN ?? '10', 10);

// ---------------------------------------------------------------- Sesion
function iguales(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function sesionValida(req) {
  try {
    const t = req.cookies && req.cookies[COOKIE];
    if (!t) return false;
    const p = jwt.verify(t, process.env.SESSION_SECRET, { algorithms: ['HS256'] });
    return p.admin === true;
  } catch {
    return false;
  }
}

const exigirPagina = (req, res, next) => (sesionValida(req) ? next() : res.redirect('/login'));
const exigirApi = (req, res, next) =>
  sesionValida(req) ? next() : res.status(401).json({ error: 'No autenticado' });

const limitadorLogin = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Espere 15 minutos.' },
});

router.post('/login', limitadorLogin, (req, res) => {
  const clave = req.body && req.body.password;
  if (typeof clave !== 'string' || !iguales(clave, process.env.ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Contraseña incorrecta' });
  }
  const token = jwt.sign({ admin: true }, process.env.SESSION_SECRET, { algorithm: 'HS256', expiresIn: '8h' });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: PROD, maxAge: 8 * 3600 * 1000 });
  res.json({ ok: true });
});

router.post('/logout', (req, res) => {
  res.clearCookie(COOKIE);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- Paginas protegidas
router.get('/', exigirPagina, (req, res) =>
  res.sendFile(path.join(__dirname, '..', 'privado', 'admin.html')));
router.get('/admin.js', exigirPagina, (req, res) =>
  res.sendFile(path.join(__dirname, '..', 'privado', 'admin.js')));

// ---------------------------------------------------------------- API protegida
// Las peticiones que modifican datos deben traer el encabezado X-Panel (defensa extra contra CSRF)
router.use('/api', exigirApi, (req, res, next) => {
  if (req.method !== 'GET' && req.get('x-panel') !== '1') {
    return res.status(403).json({ error: 'Solicitud no permitida' });
  }
  next();
});

const h = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: 'Error interno del servidor' });
  });

function nuevoToken() {
  const hex = crypto.randomBytes(12).toString('hex').toUpperCase();
  return 'LIC-' + hex.match(/.{4}/g).join('-');
}

function esFecha(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

const esLimite = (n) => Number.isInteger(n) && n >= 1 && n <= 1000;
const esLimiteSesiones = (n) => Number.isInteger(n) && n >= 1 && n <= 200;
const esDiasOffline = (n) => Number.isInteger(n) && n >= 1 && n <= 36500;   // 36500 = 100 años: sin vencimiento practico
const TIPOS = ['CUOTA', 'VITALICIA'];

function idParam(req, res, nombre = 'id') {
  const n = Number.parseInt(req.params[nombre], 10);
  if (!Number.isInteger(n) || n < 1) {
    res.status(400).json({ error: 'Identificador inválido' });
    return null;
  }
  return n;
}

// ---- Listar clientes
router.get('/api/clientes', h(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id_cliente, c.nombre_tienda, c.token_licencia, c.limite_equipos, c.limite_sesiones,
            c.fecha_corte::text AS fecha_corte, c.estado, c.contacto, c.notas, c.tipo, c.dias_offline,
            (SELECT count(*)::int FROM equipos e WHERE e.id_cliente = c.id_cliente) AS equipos_usados,
            (SELECT count(*)::int FROM sesiones s
              WHERE s.id_cliente = c.id_cliente AND s.cerrada_en IS NULL
                AND s.ultimo_latido > now() - make_interval(mins => $2::int)) AS sesiones_activas,
            CASE WHEN c.tipo = 'VITALICIA' THEN 'VITALICIA'
                 WHEN c.fecha_corte >= ${HOY} THEN 'AL_DIA'
                 WHEN c.fecha_corte + $1::int >= ${HOY} THEN 'EN_GRACIA'
                 ELSE 'VENCIDO' END AS estado_pago,
            CASE WHEN c.tipo = 'VITALICIA' THEN NULL ELSE (c.fecha_corte - ${HOY}) END AS dias_para_corte,
            (SELECT max(e.ultima_vez) FROM equipos e WHERE e.id_cliente = c.id_cliente) AS ultima_conexion
       FROM clientes c
      ORDER BY lower(c.nombre_tienda)`,
    [GRACIA, SESION_INACTIVA_MIN]
  );
  res.json(rows);
}));

// ---- Crear cliente
router.post('/api/clientes', h(async (req, res) => {
  const b = req.body || {};
  const nombre = String(b.nombre_tienda ?? '').trim();
  const limite = Number(b.limite_equipos);
  const limiteSes = b.limite_sesiones === undefined ? 3 : Number(b.limite_sesiones);
  const fecha = b.fecha_corte ? String(b.fecha_corte) : null;
  const contacto = String(b.contacto ?? '').trim().slice(0, 200);
  const notas = String(b.notas ?? '').trim().slice(0, 1000);
  const tipo = b.tipo === undefined ? 'CUOTA' : String(b.tipo);
  const diasOff = b.dias_offline === undefined ? 3 : Number(b.dias_offline);

  if (!nombre || nombre.length > 100)
    return res.status(400).json({ error: 'El nombre de la tienda es obligatorio (máx. 100 caracteres)' });
  if (!esLimite(limite))
    return res.status(400).json({ error: 'El límite de equipos debe ser un número entero entre 1 y 1000' });
  if (!esLimiteSesiones(limiteSes))
    return res.status(400).json({ error: 'El límite de sesiones simultáneas debe ser un entero entre 1 y 200' });
  if (fecha !== null && !esFecha(fecha))
    return res.status(400).json({ error: 'Fecha de corte inválida' });
  if (!TIPOS.includes(tipo))
    return res.status(400).json({ error: 'Tipo de licencia inválido' });
  if (!esDiasOffline(diasOff))
    return res.status(400).json({ error: 'Los días sin conexión deben ser un entero entre 1 y 36500 (36500 = 100 años, sin vencimiento práctico)' });

  const { rows } = await pool.query(
    `INSERT INTO clientes (nombre_tienda, token_licencia, limite_equipos, limite_sesiones, fecha_corte, contacto, notas, tipo, dias_offline)
     VALUES ($1, $2, $3, $4, COALESCE($5::date, ${HOY} + 30), $6, $7, $8, $9)
     RETURNING id_cliente, token_licencia`,
    [nombre, nuevoToken(), limite, limiteSes, fecha, contacto, notas, tipo, diasOff]
  );
  res.status(201).json(rows[0]);
}));

// ---- Editar cliente (nombre, limite de equipos, fecha de corte, contacto, notas)
router.put('/api/clientes/:id', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const b = req.body || {};
  const nombre = b.nombre_tienda === undefined ? null : String(b.nombre_tienda).trim();
  const limite = b.limite_equipos === undefined ? null : Number(b.limite_equipos);
  const limiteSes = b.limite_sesiones === undefined ? null : Number(b.limite_sesiones);
  const fecha = b.fecha_corte ? String(b.fecha_corte) : null;
  const contacto = b.contacto === undefined ? null : String(b.contacto).trim().slice(0, 200);
  const notas = b.notas === undefined ? null : String(b.notas).trim().slice(0, 1000);
  const tipo = b.tipo === undefined ? null : String(b.tipo);
  const diasOff = b.dias_offline === undefined ? null : Number(b.dias_offline);

  if (tipo !== null && !TIPOS.includes(tipo))
    return res.status(400).json({ error: 'Tipo de licencia inválido' });
  if (diasOff !== null && !esDiasOffline(diasOff))
    return res.status(400).json({ error: 'Los días sin conexión deben ser un entero entre 1 y 36500 (36500 = 100 años, sin vencimiento práctico)' });
  if (nombre !== null && (!nombre || nombre.length > 100))
    return res.status(400).json({ error: 'Nombre de tienda inválido' });
  if (limite !== null && !esLimite(limite))
    return res.status(400).json({ error: 'El límite de equipos debe ser un número entero entre 1 y 1000' });
  if (limiteSes !== null && !esLimiteSesiones(limiteSes))
    return res.status(400).json({ error: 'El límite de sesiones simultáneas debe ser un entero entre 1 y 200' });
  if (fecha !== null && !esFecha(fecha))
    return res.status(400).json({ error: 'Fecha de corte inválida' });

  const r = await pool.query(
    `UPDATE clientes SET
        nombre_tienda   = COALESCE($2, nombre_tienda),
        limite_equipos  = COALESCE($3, limite_equipos),
        limite_sesiones = COALESCE($7, limite_sesiones),
        fecha_corte     = COALESCE($4::date, fecha_corte),
        contacto        = COALESCE($5, contacto),
        notas           = COALESCE($6, notas),
        tipo            = COALESCE($8, tipo),
        dias_offline    = COALESCE($9, dias_offline)
      WHERE id_cliente = $1`,
    [id, nombre, limite, fecha, contacto, notas, limiteSes, tipo, diasOff]
  );
  if (!r.rowCount) return res.status(404).json({ error: 'Cliente no encontrado' });
  res.json({ ok: true });
}));

// ---- Activar / suspender
router.post('/api/clientes/:id/estado', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const estado = req.body && req.body.estado;
  if (!['ACTIVO', 'SUSPENDIDO'].includes(estado))
    return res.status(400).json({ error: 'Estado inválido' });
  const r = await pool.query('UPDATE clientes SET estado = $2 WHERE id_cliente = $1', [id, estado]);
  if (!r.rowCount) return res.status(404).json({ error: 'Cliente no encontrado' });
  res.json({ ok: true });
}));

// ---- Registrar pago de cuota: corre la fecha de corte N dias
//      (desde la fecha de corte actual, o desde hoy si ya estaba vencida)
router.post('/api/clientes/:id/renovar', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const dias = Number(req.body && req.body.dias);
  if (!Number.isInteger(dias) || dias < 1 || dias > 366)
    return res.status(400).json({ error: 'Días inválidos (1 a 366)' });
  const { rows } = await pool.query(
    `UPDATE clientes SET fecha_corte = GREATEST(fecha_corte, ${HOY}) + $2::int
      WHERE id_cliente = $1 AND tipo = 'CUOTA' RETURNING fecha_corte::text AS fecha_corte`,
    [id, dias]
  );
  if (!rows.length) {
    const ex = await pool.query('SELECT 1 FROM clientes WHERE id_cliente = $1', [id]);
    return ex.rowCount
      ? res.status(400).json({ error: 'Es una licencia vitalicia: no tiene cuotas que registrar' })
      : res.status(404).json({ error: 'Cliente no encontrado' });
  }
  res.json(rows[0]);
}));

// ---- Regenerar token (si el cliente lo filtro o lo compartio)
router.post('/api/clientes/:id/regenerar-token', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const { rows } = await pool.query(
    'UPDATE clientes SET token_licencia = $2 WHERE id_cliente = $1 RETURNING token_licencia',
    [id, nuevoToken()]
  );
  if (!rows.length) return res.status(404).json({ error: 'Cliente no encontrado' });
  res.json(rows[0]);
}));

// ---- Equipos registrados
router.get('/api/clientes/:id/equipos', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const { rows } = await pool.query(
    `SELECT id, hardware_id, nombre_equipo, primera_vez, ultima_vez
       FROM equipos WHERE id_cliente = $1 ORDER BY primera_vez`,
    [id]
  );
  res.json(rows);
}));

router.delete('/api/clientes/:id/equipos', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const r = await pool.query('DELETE FROM equipos WHERE id_cliente = $1', [id]);
  res.json({ eliminados: r.rowCount });
}));

router.delete('/api/clientes/:id/equipos/:eid', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const eid = idParam(req, res, 'eid'); if (eid === null) return;
  const r = await pool.query('DELETE FROM equipos WHERE id = $1 AND id_cliente = $2', [eid, id]);
  res.json({ eliminados: r.rowCount });
}));

// ---- Sesiones activas (solo las ve y controla el dueño del software desde este panel)
router.get('/api/clientes/:id/sesiones', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const { rows } = await pool.query(
    `SELECT s.id, s.usuario, s.rol, s.origen, s.iniciada, s.ultimo_latido,
            e.nombre_equipo, s.hardware_id
       FROM sesiones s
       LEFT JOIN equipos e ON e.id_cliente = s.id_cliente AND e.hardware_id = s.hardware_id
      WHERE s.id_cliente = $1 AND s.cerrada_en IS NULL
        AND s.ultimo_latido > now() - make_interval(mins => $2::int)
      ORDER BY s.iniciada`,
    [id, SESION_INACTIVA_MIN]
  );
  res.json(rows);
}));

// Cierra una sesion: el almacen se entera en su proximo latido (maximo ~1 minuto)
router.post('/api/clientes/:id/sesiones/:sid/cerrar', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const sid = idParam(req, res, 'sid'); if (sid === null) return;
  const r = await pool.query(
    `UPDATE sesiones SET cerrada_en = now(), cerrada_por = 'DUENO'
      WHERE id = $1 AND id_cliente = $2 AND cerrada_en IS NULL`,
    [sid, id]
  );
  res.json({ cerradas: r.rowCount });
}));

router.post('/api/clientes/:id/sesiones/cerrar-todas', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const r = await pool.query(
    `UPDATE sesiones SET cerrada_en = now(), cerrada_por = 'DUENO'
      WHERE id_cliente = $1 AND cerrada_en IS NULL`,
    [id]
  );
  res.json({ cerradas: r.rowCount });
}));

// ---- Código de rescate del administrador del almacén (recuperación de contraseña, nivel 3)
// Se genera para UN equipo (el PC servidor) y UN usuario, vence en pocas horas y sirve una sola vez. No se guarda el código.
// Entréguelo solo a quien haya verificado como el administrador de la tienda (por ejemplo, por una llamada al contacto registrado).
router.get('/api/clientes/:id/codigos-recuperacion', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const { rows } = await pool.query(
    `SELECT emitido_en, expira_en, usuario, nombre_equipo, left(hardware_id, 8) AS equipo, (expira_en > now()) AS vigente
       FROM codigos_recuperacion WHERE id_cliente = $1 ORDER BY id DESC LIMIT 10`, [id]);
  res.json(rows);
}));

router.post('/api/clientes/:id/codigo-recuperacion', h(async (req, res) => {
  const id = idParam(req, res); if (id === null) return;
  const b = req.body || {};
  const equipoId = Number(b.equipo_id);
  const usuario = String(b.usuario ?? '').trim().toLowerCase();
  const horas = b.horas === undefined ? 4 : Number(b.horas);
  if (!Number.isInteger(equipoId) || equipoId < 1) return res.status(400).json({ error: 'Elija el equipo (el PC servidor del almacén)' });
  if (!/^[a-z0-9._@-]{1,50}$/.test(usuario)) return res.status(400).json({ error: 'Escriba el usuario del administrador (letras, números, punto, guion o guion bajo)' });
  if (!Number.isInteger(horas) || horas < 1 || horas > 24) return res.status(400).json({ error: 'La validez debe ser de 1 a 24 horas' });

  const eq = (await pool.query('SELECT hardware_id, nombre_equipo FROM equipos WHERE id = $1 AND id_cliente = $2', [equipoId, id])).rows[0];
  if (!eq) return res.status(404).json({ error: 'Ese equipo no pertenece a este cliente' });

  const c = emitirCodigo({ hardwareId: eq.hardware_id, usuario, horas });
  await pool.query(
    `INSERT INTO codigos_recuperacion (id_cliente, hardware_id, nombre_equipo, usuario, jti, emitido_en, expira_en)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, eq.hardware_id, eq.nombre_equipo, usuario, c.jti, c.emitido, c.expira]);
  res.status(201).json({ codigo: c.codigo, expira_en: c.expira, equipo: eq.nombre_equipo, usuario });
}));

// ---- Actividad reciente
router.get('/api/log', h(async (req, res) => {
  const limite = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const { rows } = await pool.query(
    `SELECT l.fecha, c.nombre_tienda, l.token_parcial, l.hardware_id, l.codigo, l.ip
       FROM log_verificaciones l
       LEFT JOIN clientes c ON c.id_cliente = l.id_cliente
      ORDER BY l.id DESC LIMIT $1`,
    [limite]
  );
  res.json(rows);
}));

module.exports = router;
