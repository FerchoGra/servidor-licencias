// =====================================================================
// Prueba del control de sesiones simultaneas del servidor de licencias.
// SOLO contra un servidor LOCAL con base de datos de prueba (nunca contra Render/Neon reales).
//
// Uso (PowerShell, desde la carpeta servidor-licencias, con el servidor ya iniciado):
//   $env:ADMIN_PASSWORD = "su-clave-de-admin-de-prueba"     # opcional: activa la prueba de cierre desde el panel
//   node scripts/prueba_sesiones.js LIC-XXXX-XXXX-XXXX [http://localhost:3000] [--dejar]
//
//   --dejar  : no limpia al final; las sesiones quedan abiertas para verlas en /admin (boton "Sesiones").
//
// Use un cliente NUEVO de prueba (con limite de equipos >= 1 y, por ejemplo, 2 sesiones simultaneas).
// La prueba registra un equipo llamado PC-PRUEBA en ese cliente.
// =====================================================================
const crypto = require('crypto');

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const DEJAR = process.argv.includes('--dejar');
const [TOKEN, URL = 'http://localhost:3000'] = args;

if (!TOKEN) {
  console.log('Uso: node scripts/prueba_sesiones.js LIC-XXXX-XXXX-XXXX [http://localhost:3000] [--dejar]');
  process.exit(1);
}
if (!/localhost|127\.0\.0\.1/.test(URL)) {
  console.log('Por seguridad esta prueba solo corre contra localhost. URL recibida: ' + URL);
  process.exit(1);
}

const HW = 'prueba-' + crypto.createHash('sha256').update('equipo-de-prueba-sesiones').digest('hex').slice(0, 40);
const PREFIJO = 'prueba-' + crypto.randomBytes(3).toString('hex') + '-';   // ids unicos por corrida
const id = (n) => `${PREFIJO}${n}`;

let fallas = 0;
function verificar(nombre, ok, detalle = '') {
  console.log((ok ? '  OK     ' : '  FALLA  ') + nombre + (ok || !detalle ? '' : '   -> ' + detalle));
  if (!ok) fallas++;
}

async function post(ruta, cuerpo, extraHeaders = {}) {
  const r = await fetch(URL + ruta, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify(cuerpo),
  });
  const b = await r.json().catch(() => ({}));
  let datos = null;
  try { datos = b.payload ? JSON.parse(b.payload) : null; } catch { /* sin payload */ }
  return { status: r.status, b, datos, headers: r.headers };
}

const base = () => ({
  token_licencia: TOKEN,
  hardware_id: HW,
  nombre_equipo: 'PC-PRUEBA',
  nonce: crypto.randomBytes(8).toString('hex'),
});
const ses = (cuerpo) => post('/api/sesion', { ...base(), ...cuerpo });
const abrir = (n, usuario) =>
  ses({ accion: 'abrir', sesion: { sesion_id: id(n), usuario: usuario || 'prueba-u' + n, rol: 'VENDEDOR', origen: '192.168.1.' + (10 + n) } });
const cerrar = (n) => ses({ accion: 'cerrar', sesion_id: id(n) });
const latido = (numeros, extra = []) =>
  ses({
    accion: 'latido',
    activas: [...numeros.map((n) => ({ sesion_id: id(n), usuario: 'prueba-u' + n, rol: 'VENDEDOR', origen: '192.168.1.' + (10 + n) })), ...extra],
  });

(async () => {
  console.log(`\nServidor: ${URL}\nEquipo de prueba: ${HW}\n`);

  // ---- 0. Licencia y limite
  console.log('0) Licencia');
  const v = await post('/api/verificar', base());
  verificar('verificar responde 200 (token valido, vigente, hay cupo de equipo)', v.status === 200, `status ${v.status}: ${v.b.mensaje || ''}`);
  if (v.status !== 200) { console.log('\nNo se puede continuar sin licencia valida.'); process.exit(1); }
  const L = v.datos.limite_sesiones;
  verificar('el payload firmado trae limite_sesiones', Number.isInteger(L) && L >= 1, String(L));
  console.log(`  (limite de sesiones de este cliente: ${L})\n`);

  // ---- 1. Llenar el cupo
  console.log('1) Llenar el cupo');
  let todoAbierto = true;
  for (let n = 1; n <= L; n++) {
    const r = await abrir(n);
    if (r.status !== 200) todoAbierto = false;
  }
  verificar(`abrir ${L} sesion(es) hasta el limite -> todas 200`, todoAbierto);

  const extra = await abrir(L + 1);
  verificar('abrir una mas -> 409 LIMITE_SESIONES', extra.status === 409 && extra.b.codigo === 'LIMITE_SESIONES', `status ${extra.status} ${extra.b.codigo}`);
  verificar('el 409 indica que la licencia sigue valida', extra.b.licencia_valida === true);
  verificar('el mensaje es neutro (no revela quien ocupa los cupos)', !/prueba-u|usuario/i.test(extra.b.mensaje || ''), extra.b.mensaje);

  const rep = await abrir(1);
  verificar('reintentar abrir una sesion ya abierta es idempotente -> 200', rep.status === 200, `status ${rep.status}`);

  // ---- 2. Cerrar y reutilizar el cupo
  console.log('\n2) Cerrar y reutilizar cupo');
  const c1 = await cerrar(1);
  verificar('cerrar sesion (logout) -> 200', c1.status === 200);
  const nueva = await abrir(L + 1);
  verificar('ahora SI se puede abrir otra -> 200', nueva.status === 200, `status ${nueva.status} ${nueva.b.codigo || ''}`);

  // Sesiones activas ahora: 2..L+1
  const activas = []; for (let n = 2; n <= L + 1; n++) activas.push(n);

  // ---- 3. Latido normal
  console.log('\n3) Latido');
  const l1 = await latido(activas);
  verificar('latido con las sesiones activas -> 200 firmado', l1.status === 200 && !!l1.datos);
  verificar('no pide cerrar ninguna', l1.datos && Array.isArray(l1.datos.cerrar_sesiones) && l1.datos.cerrar_sesiones.length === 0, JSON.stringify(l1.datos && l1.datos.cerrar_sesiones));

  // ---- 4. Exceso: el almacen reporta una sesion que el panel no conocia y no hay cupo
  console.log('\n4) Sesion desconocida sin cupo (login hecho sin internet)');
  const huerfana = { sesion_id: id('huerfana'), usuario: 'prueba-offline', rol: 'VENDEDOR', origen: '192.168.1.99' };
  const l2 = await latido(activas, [huerfana]);
  verificar('latido con una sesion de mas -> 200', l2.status === 200);
  verificar('la sesion de mas aparece en cerrar_sesiones (exceso)', l2.datos && l2.datos.cerrar_sesiones.includes(huerfana.sesion_id), JSON.stringify(l2.datos && l2.datos.cerrar_sesiones));
  verificar('las sesiones antiguas NO se cierran', l2.datos && activas.every((n) => !l2.datos.cerrar_sesiones.includes(id(n))));
  const reab = await ses({ accion: 'abrir', sesion: huerfana });
  verificar('reabrir la sesion cerrada por exceso -> 409 SESION_CERRADA', reab.status === 409 && reab.b.codigo === 'SESION_CERRADA', `status ${reab.status} ${reab.b.codigo}`);

  // ---- 5. Cierre desde el panel (dueño)
  console.log('\n5) Cierre desde el panel del dueño');
  const clave = process.env.ADMIN_PASSWORD;
  if (!clave) {
    console.log('  (omitida: defina $env:ADMIN_PASSWORD para probarla automaticamente; o hagalo a mano: /admin > Sesiones > Cerrar)');
  } else {
    const lg = await post('/admin/login', { password: clave });
    const setCookie = (lg.headers.getSetCookie ? lg.headers.getSetCookie() : [lg.headers.get('set-cookie')]).filter(Boolean);
    const cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
    verificar('login en el panel', lg.status === 200 && !!cookie, `status ${lg.status}`);
    if (cookie) {
      const h = { Cookie: cookie, 'X-Panel': '1' };
      const get = async (ruta) => (await fetch(URL + ruta, { headers: h })).json();
      const clientes = await get('/admin/api/clientes');
      const cli = clientes.find((c) => c.token_licencia === TOKEN);
      verificar('el cliente aparece con limite_sesiones y sesiones_activas', !!cli && cli.limite_sesiones === L && cli.sesiones_activas === activas.length,
        cli ? `limite=${cli.limite_sesiones} activas=${cli.sesiones_activas} (esperado ${L} y ${activas.length})` : 'cliente no encontrado');
      if (cli) {
        const lista = await get(`/admin/api/clientes/${cli.id_cliente}/sesiones`);
        const objetivo = lista.find((s) => s.usuario === 'prueba-u' + activas[0]);
        verificar('el panel lista las sesiones activas con usuario y equipo', lista.length === activas.length && !!objetivo && objetivo.nombre_equipo === 'PC-PRUEBA',
          JSON.stringify(lista.map((s) => s.usuario)));
        if (objetivo) {
          const r = await fetch(`${URL}/admin/api/clientes/${cli.id_cliente}/sesiones/${objetivo.id}/cerrar`, { method: 'POST', headers: { ...h, 'Content-Type': 'application/json' } });
          verificar('cerrar una sesion desde el panel', r.status === 200);
          const l3 = await latido(activas);   // el almacen aun la reporta como suya
          verificar('el siguiente latido devuelve esa sesion en cerrar_sesiones', l3.datos && l3.datos.cerrar_sesiones.includes(id(activas[0])), JSON.stringify(l3.datos && l3.datos.cerrar_sesiones));
          const intento = await ses({ accion: 'abrir', sesion: { sesion_id: id(activas[0]), usuario: 'prueba-u' + activas[0] } });
          verificar('esa sesion no puede reabrirse con el mismo id -> 409', intento.status === 409);
          activas.shift();                   // el almacen la expulsa
          const nueva2 = await abrir(L + 2);
          verificar('el cupo liberado por el dueño se puede usar -> 200', nueva2.status === 200, `status ${nueva2.status} ${nueva2.b.codigo || ''}`);
          activas.push(L + 2);
        }
      }
    }
  }

  // ---- 6. Limpieza
  if (DEJAR) {
    console.log('\n6) Limpieza OMITIDA (--dejar). Abra /admin > Sesiones para verlas; use "Cerrar todas" al terminar.');
  } else {
    console.log('\n6) Limpieza');
    for (const n of [...activas]) await cerrar(n);
    const fin = await latido([]);
    verificar('latido vacio -> 200 (todas las sesiones quedaron cerradas)', fin.status === 200);
  }

  console.log(fallas ? `\nRESULTADO: ${fallas} FALLA(S). Copie esta salida completa y envíamela.\n` : '\nRESULTADO: todo OK.\n');
  process.exit(fallas ? 1 : 0);
})().catch((e) => {
  console.error('\nError inesperado:', e.message);
  console.error('¿Esta el servidor iniciado (npm start) en ' + URL + '?');
  process.exit(1);
});
