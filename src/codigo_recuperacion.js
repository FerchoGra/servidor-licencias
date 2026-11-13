// Código de RESCATE del administrador de un almacén (recuperación de contraseña, nivel 3).
// Lo genera el dueño del software desde /admin cuando el administrador del cliente perdió su código de recuperación.
// Es un código FIRMADO con la misma llave Ed25519 de las licencias: el almacén lo valida SIN internet con la llave pública
// que ya trae. No se guarda en ninguna parte: se muestra una vez (aquí solo queda constancia de que se emitió).
//
// Qué lo hace seguro (todo va firmado, nada se puede cambiar sin invalidarlo):
//   * es para UN equipo (huella del PC servidor) y UN usuario: en otro PC o para otro usuario no sirve;
//   * vence en pocas horas (1 a 24; por defecto 4);
//   * es de UN solo uso (el almacén recuerda su identificador `jti`).
// Importante: es un código «al portador»: quien lo tenga, esté frente a ese PC, conozca el usuario y lo use a tiempo,
// puede fijar una contraseña nueva. Por eso vence rápido y se entrega solo al administrador, tras verificar quién es.
//
// FORMATO (92 bytes → Base32 → «RC1-XXXXXX-XXXXXX-…», 148 letras/números en grupos de 6; el almacén ignora guiones y espacios):
//    0      versión = 1
//    1..4   emitido (segundos Unix, uint32 BE)
//    5      horas de validez (1..24)
//    6..13  jti: 8 bytes aleatorios (identificador de un solo uso)
//    14..21 huella del equipo:  SHA-256('hw|'  + hardware_id)[0..8)
//    22..27 usuario:            SHA-256('usr|' + usuario en minúsculas)[0..6)
//    28..91 firma Ed25519 de  ETIQUETA || bytes[0..28)
// ESTE FORMATO ES UN CONTRATO con servidor-almacen/src/recuperacion_soporte.js: si se cambia aquí, se cambia allá.
'use strict';
const crypto = require('crypto');

const ETIQUETA = Buffer.from('INVENTARY-RECUPERACION-ADMIN-v1\0');
const VERSION = 1;
const LARGO_CUERPO = 28;
const LARGO_TOTAL = LARGO_CUERPO + 64;
const ALFABETO = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';   // Base32 (RFC 4648), sin relleno
const PREFIJO = 'RC1';

const huellaEquipo = (hardwareId) => crypto.createHash('sha256').update('hw|' + String(hardwareId)).digest().subarray(0, 8);
const huellaUsuario = (usuario) => crypto.createHash('sha256').update('usr|' + String(usuario).trim().toLowerCase()).digest().subarray(0, 6);

function base32(buf) {
  let bits = 0, acum = 0, s = '';
  for (const b of buf) { acum = (acum << 8) | b; bits += 8; while (bits >= 5) { s += ALFABETO[(acum >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) s += ALFABETO[(acum << (5 - bits)) & 31];
  return s;
}
function desdeBase32(s) {
  let bits = 0, acum = 0; const out = [];
  for (const c of s) {
    const v = ALFABETO.indexOf(c);
    if (v < 0) return null;
    acum = (acum << 5) | v; bits += 5;
    if (bits >= 8) { out.push((acum >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// firmarBytes: (Buffer) => Buffer de 64 bytes. En producción es firma.firmarBytes; en pruebas puede ser otra llave.
function emitirCodigo({ hardwareId, usuario, horas = 4, ahora = Date.now(), firmarBytes = require('./firma').firmarBytes }) {
  if (!hardwareId) throw new Error('Falta el equipo');
  if (!/^[a-z0-9._@-]{1,50}$/.test(String(usuario).trim().toLowerCase())) throw new Error('Usuario inválido');
  if (!Number.isInteger(horas) || horas < 1 || horas > 24) throw new Error('Las horas de validez deben ser un entero de 1 a 24');
  const emitido = Math.floor(ahora / 1000);
  const jti = crypto.randomBytes(8);
  const cuerpo = Buffer.alloc(LARGO_CUERPO);
  cuerpo[0] = VERSION;
  cuerpo.writeUInt32BE(emitido, 1);
  cuerpo[5] = horas;
  jti.copy(cuerpo, 6);
  huellaEquipo(hardwareId).copy(cuerpo, 14);
  huellaUsuario(usuario).copy(cuerpo, 22);
  const firma = firmarBytes(Buffer.concat([ETIQUETA, cuerpo]));
  const texto = base32(Buffer.concat([cuerpo, firma]));
  return {
    codigo: PREFIJO + '-' + texto.match(/.{1,6}/g).join('-'),
    jti: jti.toString('hex'),
    emitido: new Date(emitido * 1000),
    expira: new Date((emitido + horas * 3600) * 1000),
  };
}

// Lectura + verificación de firma (la usa la prueba; el almacén tiene su propia copia, con las comprobaciones de equipo/usuario/hora)
function leerCodigo(texto, llavePublica) {
  const n = String(texto ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!n.startsWith(PREFIJO)) return null;
  const buf = desdeBase32(n.slice(PREFIJO.length));
  if (!buf || buf.length !== LARGO_TOTAL || buf[0] !== VERSION) return null;
  const cuerpo = buf.subarray(0, LARGO_CUERPO);
  if (!crypto.verify(null, Buffer.concat([ETIQUETA, cuerpo]), llavePublica, buf.subarray(LARGO_CUERPO))) return null;
  return { emitido: cuerpo.readUInt32BE(1), horas: cuerpo[5], jti: cuerpo.subarray(6, 14).toString('hex'),
           equipo: cuerpo.subarray(14, 22), usuario: cuerpo.subarray(22, 28) };
}

module.exports = { emitirCodigo, leerCodigo, huellaEquipo, huellaUsuario, ETIQUETA, LARGO_TOTAL };
