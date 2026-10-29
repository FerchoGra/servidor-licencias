// Uso: npm run generar-llaves
const crypto = require('crypto');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const privada = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
const publica = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const sesion = crypto.randomBytes(32).toString('hex');

console.log('\n=== Copie estas lineas en su archivo .env (y en Render) ===\n');
console.log('SESSION_SECRET=' + sesion);
console.log('LICENSE_PRIVATE_KEY=' + privada);
console.log('\n=== LLAVE PUBLICA: va DENTRO de la app del cliente (no es secreta) ===\n');
console.log(publica + '\n');
console.log('IMPORTANTE: guarde la llave privada. Si la pierde o la cambia, todas las apps');
console.log('instaladas rechazaran al servidor hasta que las actualice con la nueva publica.\n');
