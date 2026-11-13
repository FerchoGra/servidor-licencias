// Prueba del código de rescate del administrador (panel). SOLO contra servidor LOCAL y base de PRUEBA.
// Uso: con el servidor ya iniciado (ADMIN_PASSWORD y DATABASE_URL de prueba en el entorno; el nombre de la base debe contener «prueba»):
//   node scripts/prueba_codigo_recuperacion.js [http://localhost:3000] [ruta/al/almacen/src/recuperacion_soporte.js]
// Si se da la ruta del verificador del almacén, también comprueba que el código que emite el panel lo acepta el almacén.
'use strict';
require('dotenv').config();
const crypto = require('crypto');
const { Pool } = require('pg');

const URL = process.argv[2] || 'http://localhost:3000';
const RUTA_ALMACEN = process.argv[3];
if (!/localhost|127\.0\.0\.1/.test(URL)) { console.log('Solo contra localhost'); process.exit(1); }
const base = decodeURIComponent((process.env.DATABASE_URL || '').split('/').pop().split('?')[0]);
if (!/prueba/i.test(base)) { console.log(`Me niego: la base «${base}» no contiene «prueba»`); process.exit(2); }
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

let fallas = 0, cookie = '';
const ver = (n, ok, d = '') => { console.log((ok ? '  OK     ' : '  FALLA  ') + n + (ok || !d ? '' : '   -> ' + d)); if (!ok) fallas++; };
async function llamar(metodo, ruta, cuerpo, { auth = true, panel = true } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (auth && cookie) h.Cookie = cookie;
  if (panel) h['X-Panel'] = '1';
  const r = await fetch(URL + ruta, { method: metodo, headers: h, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  return { s: r.status, b: await r.json().catch(() => ({})), r };
}

(async () => {
  const l = await fetch(URL + '/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }) });
  cookie = (l.headers.get('set-cookie') || '').split(';')[0];
  ver('login del panel', l.status === 200 && cookie);

  const HW = crypto.randomBytes(24).toString('hex');
  const tienda = (await pool.query("INSERT INTO clientes (nombre_tienda, token_licencia, fecha_corte) VALUES ('Tienda prueba rescate','LIC-PRUEBA-RESC-'||substr(md5(random()::text),1,6), now()+interval '30 days') RETURNING id_cliente")).rows[0].id_cliente;
  const otra = (await pool.query("INSERT INTO clientes (nombre_tienda, token_licencia, fecha_corte) VALUES ('Otra tienda prueba','LIC-PRUEBA-OTRA-'||substr(md5(random()::text),1,6), now()+interval '30 days') RETURNING id_cliente")).rows[0].id_cliente;
  const eq = (await pool.query("INSERT INTO equipos (id_cliente, hardware_id, nombre_equipo) VALUES ($1,$2,'PC-CAJA') RETURNING id", [tienda, HW])).rows[0].id;
  const eqOtro = (await pool.query("INSERT INTO equipos (id_cliente, hardware_id, nombre_equipo) VALUES ($1,$2,'PC-AJENO') RETURNING id", [otra, crypto.randomBytes(24).toString('hex')])).rows[0].id;
  const RUTA = `/admin/api/clientes/${tienda}/codigo-recuperacion`;

  ver('sin sesión → 401', (await llamar('POST', RUTA, { equipo_id: eq, usuario: 'admin' }, { auth: false })).s === 401);
  ver('sin X-Panel → 403', (await llamar('POST', RUTA, { equipo_id: eq, usuario: 'admin' }, { panel: false })).s === 403);
  ver('equipo de OTRO cliente → 404', (await llamar('POST', RUTA, { equipo_id: eqOtro, usuario: 'admin' })).s === 404);
  ver('usuario inválido → 400', (await llamar('POST', RUTA, { equipo_id: eq, usuario: 'ad min!' })).s === 400);
  ver('horas fuera de rango → 400', (await llamar('POST', RUTA, { equipo_id: eq, usuario: 'admin', horas: 99 })).s === 400);
  ver('sin equipo → 400/404', [400, 404].includes((await llamar('POST', RUTA, { usuario: 'admin' })).s));

  const r = await llamar('POST', RUTA, { equipo_id: eq, usuario: ' Admin ', horas: 2 });
  ver('emitir → 201 con código RC1-', r.s === 201 && /^RC1-/.test(r.b.codigo || ''), JSON.stringify(r.b).slice(0, 120));
  ver('el código es RC1 + 148 caracteres base32 (92 bytes)', (r.b.codigo || '').replace(/-/g, '').length === 3 + 148, String((r.b.codigo || '').length));
  const filas = (await pool.query('SELECT * FROM codigos_recuperacion WHERE id_cliente=$1', [tienda])).rows;
  ver('queda una constancia (usuario en minúsculas, equipo, vencimiento)', filas.length === 1 && filas[0].usuario === 'admin' && filas[0].hardware_id === HW && filas[0].expira_en > filas[0].emitido_en);
  ver('el código NO se guarda en la base', !JSON.stringify(filas).includes((r.b.codigo || 'x').slice(4, 24)));
  const h = await llamar('GET', `/admin/api/clientes/${tienda}/codigos-recuperacion`);
  ver('historial: 1 fila vigente, sin el código ni la huella completa', h.s === 200 && h.b.length === 1 && h.b[0].vigente === true && !JSON.stringify(h.b).includes(HW) && !JSON.stringify(h.b).includes('RC1'), JSON.stringify(h.b).slice(0, 200));

  if (RUTA_ALMACEN) {
    const { verificarCodigoSoporte, llavePublicaDeBase64 } = require(require('path').resolve(RUTA_ALMACEN));
    const pub = crypto.createPublicKey(crypto.createPrivateKey({ key: Buffer.from(process.env.LICENSE_PRIVATE_KEY, 'base64'), format: 'der', type: 'pkcs8' })).export({ type: 'spki', format: 'der' }).toString('base64');
    const llave = llavePublicaDeBase64(pub);
    const v = verificarCodigoSoporte(r.b.codigo, { llavePublica: llave, hardwareId: HW, usuario: 'admin' });
    ver('INTEROP: el almacén acepta el código emitido por el panel', v.ok === true, JSON.stringify(v));
    ver('INTEROP: jti del almacén = jti guardado en el panel', v.ok && v.jti === filas[0].jti);
    ver('INTEROP: otro equipo se rechaza', verificarCodigoSoporte(r.b.codigo, { llavePublica: llave, hardwareId: 'z'.repeat(48), usuario: 'admin' }).motivo === 'OTRO_EQUIPO');
  }

  await pool.query('DELETE FROM clientes WHERE id_cliente = ANY($1)', [[tienda, otra]]);
  ver('al borrar el cliente se borran sus constancias (CASCADE)', (await pool.query('SELECT count(*)::int n FROM codigos_recuperacion WHERE id_cliente=$1', [tienda])).rows[0].n === 0);
  await pool.end();
  console.log(fallas ? `\n${fallas} FALLARON` : '\nTodo bien');
  process.exit(fallas ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
