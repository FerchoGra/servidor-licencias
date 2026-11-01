const express = require('express');
const rateLimit = require('express-rate-limit');
const { verificar } = require('./verificar');

const router = express.Router();

const limitador = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { autorizado: false, codigo: 'DEMASIADAS_SOLICITUDES', mensaje: 'Demasiados intentos. Espere un minuto.' },
});

const RE_TOKEN = /^[A-Za-z0-9-]{8,64}$/;
const RE_HW = /^[A-Za-z0-9_:.\-]{16,128}$/;
const RE_SESION = /^[A-Za-z0-9-]{8,64}$/;
const MAX_SESIONES_POR_LATIDO = 200;

// POST /api/verificar
// Cuerpo: { token_licencia, hardware_id, nombre_equipo?, nonce? }
router.post('/verificar', limitador, async (req, res) => {
  const b = req.body || {};
  const token = typeof b.token_licencia === 'string' ? b.token_licencia.trim() : '';
  const hardwareId = typeof b.hardware_id === 'string' ? b.hardware_id.trim() : '';
  const nombreEquipo =
    typeof b.nombre_equipo === 'string' && b.nombre_equipo.trim()
      ? b.nombre_equipo.trim().slice(0, 80)
      : null;
  const nonce = typeof b.nonce === 'string' ? b.nonce.slice(0, 64) : null;

  if (!RE_TOKEN.test(token) || !RE_HW.test(hardwareId)) {
    return res.status(400).json({
      autorizado: false,
      codigo: 'SOLICITUD_INVALIDA',
      mensaje: 'Datos de licencia o equipo con formato inválido.',
    });
  }

  try {
    const r = await verificar({ token, hardwareId, nombreEquipo, nonce, ip: req.ip });
    res.status(r.status).json(r.body);
  } catch (e) {
    console.error('Error en /api/verificar:', e);
    res.status(500).json({ autorizado: false, codigo: 'ERROR_SERVIDOR', mensaje: 'Error temporal del servidor.' });
  }
});

// ------------------------------------------------------------------------------------------
// Sesiones simultaneas.  POST /api/sesion
// Cuerpo comun: { token_licencia, hardware_id, nombre_equipo?, nonce?, accion, ... }
//   accion 'abrir'  -> { sesion: { sesion_id, usuario?, rol?, origen?, iniciada? } }
//   accion 'latido' -> { activas: [ { sesion_id, usuario?, rol?, origen?, iniciada? }, ... ] }
//   accion 'cerrar' -> { sesion_id }
// Respuestas: 200 firmada (ver verificar.js) | 403 licencia no valida |
//             409 licencia OK pero accion rechazada (LIMITE_SESIONES, SESION_CERRADA)
// ------------------------------------------------------------------------------------------
const limitadorSesion = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { autorizado: false, codigo: 'DEMASIADAS_SOLICITUDES', mensaje: 'Demasiados intentos. Espere un minuto.' },
});

const recortar = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function datosSesion(d) {
  if (!d || typeof d !== 'object' || typeof d.sesion_id !== 'string' || !RE_SESION.test(d.sesion_id)) return null;
  const t = Date.parse(d.iniciada);
  return {
    sesion_id: d.sesion_id,
    usuario: recortar(d.usuario, 60),
    rol: recortar(d.rol, 20),
    origen: recortar(d.origen, 64),
    iniciada: new Date(Number.isNaN(t) || t > Date.now() ? Date.now() : t).toISOString(),
  };
}

router.post('/sesion', limitadorSesion, async (req, res) => {
  const b = req.body || {};
  const token = typeof b.token_licencia === 'string' ? b.token_licencia.trim() : '';
  const hardwareId = typeof b.hardware_id === 'string' ? b.hardware_id.trim() : '';
  const nombreEquipo = recortar(b.nombre_equipo, 80);
  const nonce = typeof b.nonce === 'string' ? b.nonce.slice(0, 64) : null;

  const invalida = (m) => res.status(400).json({ autorizado: false, codigo: 'SOLICITUD_INVALIDA', mensaje: m });
  if (!RE_TOKEN.test(token) || !RE_HW.test(hardwareId)) return invalida('Datos de licencia o equipo con formato inválido.');

  let sesion;
  if (b.accion === 'abrir') {
    const d = datosSesion(b.sesion);
    if (!d) return invalida('Datos de sesión inválidos.');
    sesion = { accion: 'abrir', sesion: d };
  } else if (b.accion === 'cerrar') {
    if (typeof b.sesion_id !== 'string' || !RE_SESION.test(b.sesion_id)) return invalida('Datos de sesión inválidos.');
    sesion = { accion: 'cerrar', sesion_id: b.sesion_id };
  } else if (b.accion === 'latido') {
    if (!Array.isArray(b.activas) || b.activas.length > MAX_SESIONES_POR_LATIDO) return invalida('Lista de sesiones inválida.');
    const vistos = new Set();
    const activas = [];
    for (const x of b.activas) {
      const d = datosSesion(x);
      if (!d) return invalida('Datos de sesión inválidos.');
      if (vistos.has(d.sesion_id)) continue;           // ignora repetidas
      vistos.add(d.sesion_id);
      activas.push(d);
    }
    sesion = { accion: 'latido', activas };
  } else {
    return invalida('Acción de sesión desconocida.');
  }

  try {
    const r = await verificar({ token, hardwareId, nombreEquipo, nonce, ip: req.ip, sesion });
    res.status(r.status).json(r.body);
  } catch (e) {
    console.error('Error en /api/sesion:', e);
    res.status(500).json({ autorizado: false, codigo: 'ERROR_SERVIDOR', mensaje: 'Error temporal del servidor.' });
  }
});

module.exports = router;
