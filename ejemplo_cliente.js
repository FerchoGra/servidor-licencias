// =====================================================================
// EJEMPLO de como la app del cliente (Node.js / Electron) verifica su licencia.
// Esto va DENTRO de su software de inventario, no en el servidor.
// Requiere Node 18+ (fetch incluido). Para probar: node ejemplo_cliente.js LIC-XXXX-...
// =====================================================================
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 1) Configuracion embebida en la app
const URL_SERVIDOR = process.env.URL_LICENCIAS || 'http://localhost:3000';
const LLAVE_PUBLICA_B64 = process.env.LLAVE_PUBLICA || 'PEGUE_AQUI_LA_LLAVE_PUBLICA'; // la imprime: npm run generar-llaves
const ARCHIVO_CACHE = path.join(os.homedir(), '.inventario-licencia.json');

const llavePublica = () =>
  crypto.createPublicKey({ key: Buffer.from(LLAVE_PUBLICA_B64, 'base64'), format: 'der', type: 'spki' });

// 2) Huella del equipo. En produccion se recomienda el paquete "node-machine-id":
//      const { machineIdSync } = require('node-machine-id'); return machineIdSync();
//    Aqui va una version sin dependencias (nombre + sistema + procesador + tarjetas de red).
function huellaEquipo() {
  const macs = Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && !i.internal && i.mac && i.mac !== '00:00:00:00:00:00')
    .map((i) => i.mac).sort().join(',');
  const base = [os.hostname(), os.platform(), os.arch(), (os.cpus()[0] || {}).model, macs].join('|');
  return crypto.createHash('sha256').update(base).digest('hex').slice(0, 48);
}

// 3) Validacion de una respuesta firmada (sirve para la respuesta en vivo y para la copia guardada)
function validarFirmada({ payload, firma }, hardwareId, nonceEsperado) {
  const firmaOk = crypto.verify(null, Buffer.from(payload), llavePublica(), Buffer.from(firma, 'base64'));
  if (!firmaOk) return { ok: false, mensaje: 'Respuesta no autentica (firma invalida).' };

  const datos = JSON.parse(payload);
  if (datos.hardware_id !== hardwareId) return { ok: false, mensaje: 'La licencia pertenece a otro equipo.' };
  if (nonceEsperado && datos.nonce !== nonceEsperado) return { ok: false, mensaje: 'Respuesta repetida o alterada.' };
  if (new Date(datos.valido_hasta).getTime() < Date.now())
    return { ok: false, mensaje: 'Debe conectarse a internet para renovar la verificacion de la licencia.' };

  return { ok: true, datos };
}

function usarCopiaGuardada(hardwareId) {
  try {
    const guardada = JSON.parse(fs.readFileSync(ARCHIVO_CACHE, 'utf8'));
    return validarFirmada(guardada, hardwareId, null);
  } catch {
    return { ok: false, mensaje: 'No se pudo verificar la licencia y no hay verificacion previa guardada.' };
  }
}

// 4) Verificacion al iniciar sesion (y, idealmente, cada cierto tiempo mientras la app esta abierta)
async function verificarLicencia(tokenLicencia) {
  const hardware_id = huellaEquipo();
  const nonce = crypto.randomBytes(16).toString('hex');

  let r;
  try {
    r = await fetch(`${URL_SERVIDOR}/api/verificar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token_licencia: tokenLicencia, hardware_id, nombre_equipo: os.hostname(), nonce }),
      // El plan gratis de Render puede tardar ~1 minuto en "despertar": use un tiempo de espera largo
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    return usarCopiaGuardada(hardware_id);          // sin internet: usa la ultima verificacion firmada
  }

  if (r.status >= 500) return usarCopiaGuardada(hardware_id);   // servidor con problemas: tolerar

  const cuerpo = await r.json().catch(() => ({}));

  if (!r.ok || !cuerpo.autorizado) {
    // Rechazo definitivo (suspendida, vencida, limite, token invalido): se borra la copia guardada
    try { fs.unlinkSync(ARCHIVO_CACHE); } catch { /* no existia */ }
    return { ok: false, mensaje: cuerpo.mensaje || 'Licencia no autorizada.' };
  }

  const v = validarFirmada(cuerpo, hardware_id, nonce);
  if (v.ok) fs.writeFileSync(ARCHIVO_CACHE, JSON.stringify({ payload: cuerpo.payload, firma: cuerpo.firma }));
  return v;
}

module.exports = { verificarLicencia, huellaEquipo };

if (require.main === module) {
  verificarLicencia(process.argv[2] || '').then((r) => {
    if (!r.ok) return console.log('ACCESO DENEGADO:', r.mensaje);
    console.log('ACCESO PERMITIDO. Tienda:', r.datos.nombre_tienda);
    if (r.datos.dias_para_corte <= 5)
      console.log(`Aviso: la cuota vence en ${r.datos.dias_para_corte} dia(s).`);
  });
}
