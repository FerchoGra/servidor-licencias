require('dotenv').config();

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const PROD = process.env.NODE_ENV === 'production';

// --- Verificacion de configuracion al arrancar
const faltan = ['DATABASE_URL', 'ADMIN_PASSWORD', 'SESSION_SECRET', 'LICENSE_PRIVATE_KEY']
  .filter((k) => !process.env[k]);
if (faltan.length) {
  console.error('Faltan variables de entorno: ' + faltan.join(', '));
  console.error('Revise su archivo .env (vea .env.example) y ejecute: npm run generar-llaves');
  process.exit(1);
}
if (process.env.SESSION_SECRET.length < 32) {
  console.error('SESSION_SECRET debe tener al menos 32 caracteres (use: npm run generar-llaves).');
  process.exit(1);
}

const { iniciar } = require('./src/db');
const { cargarLlave } = require('./src/firma');
const apiRouter = require('./src/api');
const adminRouter = require('./src/admin');

const app = express();
if (PROD) app.set('trust proxy', 1); // detras del proxy de Render: IP real y cookies seguras

const csp = { useDefaults: true, directives: {} };
if (!PROD) csp.directives['upgrade-insecure-requests'] = null; // permite http://localhost
app.use(helmet({ contentSecurityPolicy: csp }));

app.use(express.json({ limit: '64kb' }));   // el latido puede listar hasta 200 sesiones
app.use(cookieParser());

app.get('/salud', (req, res) => res.json({ ok: true }));   // para pruebas de disponibilidad
app.use('/api', apiRouter);
app.use('/admin', adminRouter);
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.redirect('/admin'));

// Errores (por ejemplo JSON mal formado)
app.use((err, req, res, next) => {
  const status = err.status && err.status < 500 ? err.status : 500;
  if (status === 500) console.error(err);
  res.status(status).json({ autorizado: false, error: 'Solicitud inválida', codigo: 'SOLICITUD_INVALIDA' });
});

(async () => {
  cargarLlave();
  await iniciar();
  const puerto = process.env.PORT || 3000;
  app.listen(puerto, () => console.log(`Servidor de licencias activo en el puerto ${puerto}`));
})().catch((e) => {
  console.error('No se pudo iniciar:', e.message);
  process.exit(1);
});
