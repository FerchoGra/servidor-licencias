# Servidor de licencias y panel de control

Servidor Node.js + Express + PostgreSQL para controlar las licencias de su software de inventario
(licencia permanente pagada por cuotas, con límite de equipos por cliente).

## Cómo funciona

1. Usted crea un cliente en el panel: nombre, **equipos permitidos** y **fecha de corte** (próxima cuota).
   El sistema le genera un **token** (ej. `LIC-3F9A-...`) que usted entrega al cliente.
2. Al iniciar sesión, la app del cliente envía `token_licencia` + `hardware_id` a `POST /api/verificar`.
3. El servidor responde:
   - Licencia suspendida o vencida (pasada la fecha de corte + días de gracia) → **403**.
   - Equipo ya registrado → acceso.
   - Equipo nuevo → se registra solo si aún hay cupo (`limite_equipos`); si no, **403**.
4. Cuando autoriza, la respuesta va **firmada digitalmente**. La app comprueba la firma con la llave
   pública embebida, así nadie puede engañarla con un servidor falso.
5. La respuesta firmada incluye `valido_hasta`: permite trabajar **sin internet** durante los
   `dias_offline` de ese cliente (se fijan en el panel, 1 a 36500; por defecto 3; 36500 = 100 años, sin vencimiento práctico) desde la última verificación
   o latido correcto. Cuando se suspende un cliente, queda bloqueado a más tardar cuando venza esa ventana.
   Las licencias **vitalicias** (`tipo = VITALICIA`) no usan fecha de corte; las de **cuota** además nunca
   superan la fecha de corte + `DIAS_GRACIA`.

## Estructura

```
server.js              arranque del servidor
schema.sql             tablas (se crean solas al iniciar)
src/verificar.js       lógica de validación de licencia y cupo de equipos
src/api.js             POST /api/verificar
src/admin.js           login y API del panel
src/firma.js           firma digital Ed25519
public/ , privado/     páginas HTML/CSS/JS (el panel está protegido por contraseña)
scripts/generar-llaves.js
ejemplo_cliente.js     cómo verifica la licencia su app de escritorio
```

## 1. Ponerlo a andar en su computador

Requisitos: **Node.js 18 o superior** (nodejs.org, versión LTS) y su PostgreSQL local.

1. Cree una base de datos vacía llamada `licencias` (pgAdmin → clic derecho en Databases → Create).
2. Abra una terminal en esta carpeta e instale las dependencias:
   ```
   npm install
   ```
3. Genere las llaves:
   ```
   npm run generar-llaves
   ```
   Copie `SESSION_SECRET` y `LICENSE_PRIVATE_KEY`. Guarde también la **llave pública** (va en su app).
4. Cree su archivo de configuración y complételo:
   ```
   copy .env.example .env        (en Mac/Linux: cp .env.example .env)
   ```
   Edite `.env`: ponga su clave de PostgreSQL en `DATABASE_URL`, elija `ADMIN_PASSWORD` y pegue
   `SESSION_SECRET` y `LICENSE_PRIVATE_KEY`.
5. Inicie:
   ```
   npm start
   ```
6. Abra http://localhost:3000, entre con su `ADMIN_PASSWORD` y cree un cliente de prueba.

### Probar la verificación (PowerShell)

```powershell
$body = @{ token_licencia = "LIC-...SU-TOKEN..."; hardware_id = "PC-PRUEBA-0123456789"; nonce = "abc12345" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/verificar -ContentType "application/json" -Body $body
```

Repita con otros `hardware_id` (mínimo 16 caracteres) hasta superar el límite: el siguiente será rechazado.
En el panel, botón **Equipos**, verá las huellas registradas.

## 2. Publicarlo gratis en la nube (Render + Neon)

Importante (condiciones consultadas en octubre de 2026): en Render el servicio gratis **se duerme tras
15 minutos sin tráfico** y tarda cerca de 1 minuto en despertar, y la base de Postgres gratis de Render
**expira a los 30 días**. Por eso se usa Render solo para el servidor y **Neon** (Postgres gratis) para
los datos. Neon gratis ofrece 0,5 GB y suspende el cómputo tras 5 minutos sin uso (despierta al conectarse).
Revise sus páginas de precios, porque estas condiciones pueden cambiar.

**A. Base de datos en Neon**
1. Cree cuenta en neon.com y un proyecto nuevo (no pide tarjeta).
2. Copie la cadena de conexión (Connection string) con formato `postgresql://usuario:clave@host/db?sslmode=require`.

**B. Código en GitHub**
1. Cree un repositorio **privado** y suba esta carpeta. El archivo `.gitignore` ya excluye `.env` y `node_modules`.

**C. Servidor en Render**
1. En render.com: New + → **Web Service** → conecte su repositorio.
2. Configure: Language `Node`, Build Command `npm install`, Start Command `npm start`, Instance Type **Free**.
3. En *Advanced* → Health Check Path: `/salud`.
4. En *Environment Variables* agregue:

   | Variable | Valor |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | la cadena de Neon |
   | `ADMIN_PASSWORD` | su contraseña de administrador (larga) |
   | `SESSION_SECRET` | el valor generado |
   | `LICENSE_PRIVATE_KEY` | el valor generado |
   | `DIAS_GRACIA` | `5` |

5. Deploy. Render le dará una dirección `https://su-servicio.onrender.com`: ese es el panel
   (`/admin`) y el servidor al que apuntará su app (`URL_SERVIDOR` en `ejemplo_cliente.js`).

**Sobre el "sueño" del servicio gratis:** su app debe esperar hasta ~90 s en la primera verificación
(el ejemplo ya lo hace) y, gracias a `valido_hasta`, puede seguir funcionando sin respuesta del servidor.
Si prefiere que nunca duerma: el plan de pago más barato de Render (Starter) o un servicio externo que
visite `/salud` cada 10 minutos (consume las horas gratis mensuales de Render).
Recomendación: cuando venda, use **un dominio propio** (ej. `licencias.sudominio.com`) como URL fija en su
app; así podrá cambiar de proveedor sin tener que actualizar los programas ya instalados.

## 3. Uso diario del panel

- **Nuevo cliente**: nombre, equipos permitidos, fecha de corte (por defecto, 30 días). Copie el token y entréguelo.
- **Editar**: cambie el número de equipos permitidos, la fecha de corte, contacto o notas. **Regenerar token**
  invalida el anterior (si se filtró).
- **Equipos**: ver huellas registradas, quitar una (cambio de PC) o limpiar todas.
- **Pago +30 d**: registra la cuota pagada y corre la fecha de corte 30 días (desde la fecha actual de corte,
  o desde hoy si ya estaba vencida).
- **Suspender / Activar**: bloqueo remoto inmediato para nuevos inicios de sesión.
- **Estado de pago**: *Al día*, *En gracia* (pasó la fecha pero dentro de `DIAS_GRACIA`) o *Vencido* (bloqueado).
- **Actividad reciente**: últimos intentos, incluidos tokens inválidos o equipos rechazados por límite.

Nota: si baja el límite por debajo de los equipos ya registrados, los registrados siguen entrando; solo se
rechazan los nuevos. Quite equipos manualmente si quiere forzar el nuevo tope.

## 4. Seguridad: qué protege y qué no

Protege contra: compartir un token en más equipos de los pagados, servidores falsos o respuestas
alteradas (firma Ed25519 + `nonce`), adivinar tokens (96 bits + límite de intentos), acceso al panel
(contraseña, cookie `httpOnly`/`SameSite=Strict`, límite de intentos, cabeceras de seguridad).

**No puede impedir** que alguien modifique el código de su propia app para saltarse la verificación:
cualquier software que corre en el computador del cliente puede ser alterado por alguien con suficiente
conocimiento. Para dificultarlo: verifique la licencia en varios puntos (no solo al iniciar sesión), repita
la verificación periódicamente, empaquete/ofusque la app de escritorio y no deje la validación en una sola
función fácil de ubicar. Un buen contrato de licencia es parte de la protección.

Otras recomendaciones:
- Suspenda el uso, no el acceso a los datos del cliente: conviene que, con la licencia suspendida, la app
  permita al menos **consultar y exportar** su propia información. Evita disputas.
- Lo ideal es que un abogado revise el contrato de licencia y las condiciones de cuotas y suspensión.
- Cambiar `LICENSE_PRIVATE_KEY` obliga a actualizar la llave pública en todas las apps instaladas.
- Haga copias de la base de Neon de vez en cuando: `pg_dump "SU_CADENA_DE_NEON" > respaldo.sql`.
- El `hardware_id` cambia si el cliente cambia tarjeta de red o reinstala sistema; use el botón **Equipos**
  para liberar el cupo.

---

## Control de sesiones simultáneas

Además del límite de **equipos**, cada cliente tiene un límite de **sesiones simultáneas**
(usuarios conectados a la vez al almacén). Solo el dueño del software lo ve y lo cambia, desde
el panel (`/admin`): campo «Sesiones simultáneas» del cliente, botón **Sesiones** de cada fila
(lista, cierre de una o de todas). El límite viaja **firmado** en `limite_sesiones`.

### Endpoint `POST /api/sesion`

Cuerpo común: `{ token_licencia, hardware_id, nombre_equipo?, nonce?, accion, ... }`

| `accion` | Datos extra | Cuándo lo llama el almacén |
|---|---|---|
| `abrir` | `sesion: { sesion_id, usuario?, rol?, origen?, iniciada? }` | En cada login |
| `latido` | `activas: [ {sesion_id, usuario?, rol?, origen?, iniciada?}, … ]` (máx. 200) | Cada ~1 min, con **todas** las sesiones activas de ese servidor |
| `cerrar` | `sesion_id` | En cada logout |

Respuestas:

- `200` firmada (`payload` + `firma`, igual que `/api/verificar`). Incluye `limite_sesiones`; en `latido`, además `cerrar_sesiones: [ids]` con las sesiones que el dueño (o el exceso de cupo) cerró y que el almacén debe expulsar.
- `403` licencia no válida (`SUSPENDIDA`, `VENCIDA`, `LIMITE_EQUIPOS`, `TOKEN_INVALIDO`): igual que `/api/verificar`.
- `409` la licencia está bien pero se rechaza la acción: `LIMITE_SESIONES` (mensaje neutro) o `SESION_CERRADA`. **El almacén no debe borrar su caché de licencia con un 409.**

Reglas:

- Una sesión cuenta si no está cerrada y su último latido es de hace menos de `SESION_INACTIVA_MIN` minutos (10 por defecto, variable de entorno opcional).
- En `latido`, las sesiones de ese equipo que ya no vienen en la lista se liberan (con una ventana de 60 s para no cerrar una recién abierta). Las que el panel no conocía (login hecho sin internet) se registran si hay cupo; si no, se cierran por exceso, empezando por las más recientes.
- Bajar el límite por debajo de las sesiones activas no expulsa a nadie: solo bloquea nuevos inicios.
- Los latidos y cierres correctos no se anotan en «Actividad reciente»; sí los inicios de sesión y los rechazos por límite.
- Los clientes ya existentes quedan con `limite_sesiones = 3` hasta que se cambie en el panel. La migración está en `schema.sql` y se aplica sola al iniciar.
