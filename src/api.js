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

module.exports = router;
