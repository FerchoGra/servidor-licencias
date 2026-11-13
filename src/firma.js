// Firma digital Ed25519: la app del cliente verifica con la llave PUBLICA que la
// respuesta viene realmente de este servidor (evita servidores falsos / "hosts" editados).
const crypto = require('crypto');

let llave = null;

function cargarLlave() {
  const b64 = process.env.LICENSE_PRIVATE_KEY;
  if (!b64) throw new Error('Falta LICENSE_PRIVATE_KEY (ejecute: npm run generar-llaves)');
  llave = crypto.createPrivateKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'pkcs8' });
  return llave;
}

function firmar(objeto) {
  if (!llave) cargarLlave();
  const payload = JSON.stringify(objeto);
  const firma = crypto.sign(null, Buffer.from(payload), llave).toString('base64');
  return { payload, firma };
}

// Firma bytes arbitrarios (los usa el código de rescate del administrador, que NO es JSON). Quien llame debe anteponer su
// propia etiqueta de dominio para que una firma hecha para un fin no sirva para otro.
function firmarBytes(buffer) {
  if (!llave) cargarLlave();
  return crypto.sign(null, buffer, llave);
}

module.exports = { firmar, firmarBytes, cargarLlave };
