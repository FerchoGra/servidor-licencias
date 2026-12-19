-- Se ejecuta automaticamente al iniciar el servidor (es seguro repetirlo).

CREATE TABLE IF NOT EXISTS clientes (
    id_cliente      SERIAL PRIMARY KEY,
    nombre_tienda   TEXT NOT NULL,
    token_licencia  TEXT NOT NULL UNIQUE,
    limite_equipos  INT  NOT NULL DEFAULT 1 CHECK (limite_equipos >= 1),
    fecha_corte     DATE NOT NULL,                       -- proxima cuota
    estado          TEXT NOT NULL DEFAULT 'ACTIVO' CHECK (estado IN ('ACTIVO','SUSPENDIDO')),
    contacto        TEXT NOT NULL DEFAULT '',
    notas           TEXT NOT NULL DEFAULT '',
    creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Un registro por computador autorizado (las "huellas" de cada cliente)
CREATE TABLE IF NOT EXISTS equipos (
    id             SERIAL PRIMARY KEY,
    id_cliente     INT NOT NULL REFERENCES clientes(id_cliente) ON DELETE CASCADE,
    hardware_id    TEXT NOT NULL,
    nombre_equipo  TEXT,
    primera_vez    TIMESTAMPTZ NOT NULL DEFAULT now(),
    ultima_vez     TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (id_cliente, hardware_id)
);

-- Historial de intentos de verificacion (sirve para detectar uso indebido)
CREATE TABLE IF NOT EXISTS log_verificaciones (
    id             BIGSERIAL PRIMARY KEY,
    fecha          TIMESTAMPTZ NOT NULL DEFAULT now(),
    id_cliente     INT REFERENCES clientes(id_cliente) ON DELETE SET NULL,
    token_parcial  TEXT,
    hardware_id    TEXT,
    codigo         TEXT NOT NULL,
    ip             TEXT
);
CREATE INDEX IF NOT EXISTS idx_log_fecha ON log_verificaciones (fecha DESC);

-- =====================================================================
-- Control de sesiones simultaneas (migracion aditiva; segura de repetir)
-- =====================================================================

-- Maximo de usuarios conectados al mismo tiempo con esta licencia (lo fija el dueño del software).
-- Los clientes que ya existian quedan con 3 hasta que el dueño lo cambie desde el panel.
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS limite_sesiones INT NOT NULL DEFAULT 3;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clientes_limite_sesiones_check') THEN
    ALTER TABLE clientes ADD CONSTRAINT clientes_limite_sesiones_check
      CHECK (limite_sesiones >= 1 AND limite_sesiones <= 200);
  END IF;
END $$;

-- Una fila por inicio de sesion en el almacen del cliente. Una sesion esta ACTIVA si no esta
-- cerrada y su ultimo latido es reciente (SESION_INACTIVA_MIN, 10 min por defecto).
CREATE TABLE IF NOT EXISTS sesiones (
    id             BIGSERIAL PRIMARY KEY,
    id_cliente     INT  NOT NULL REFERENCES clientes(id_cliente) ON DELETE CASCADE,
    sesion_id      TEXT NOT NULL,                    -- identificador generado por el almacen
    hardware_id    TEXT NOT NULL,                    -- equipo (servidor-almacen) que la abrio
    usuario        TEXT,                             -- nombre de usuario de la app (informativo)
    rol            TEXT,
    origen         TEXT,                             -- IP/PC de la red local desde donde entro
    iniciada       TIMESTAMPTZ NOT NULL DEFAULT now(),
    registrada_en  TIMESTAMPTZ NOT NULL DEFAULT now(),
    ultimo_latido  TIMESTAMPTZ NOT NULL DEFAULT now(),
    cerrada_en     TIMESTAMPTZ,
    cerrada_por    TEXT CHECK (cerrada_por IN ('DUENO','USUARIO','ALMACEN','EXCESO')),
    UNIQUE (id_cliente, sesion_id)
);
CREATE INDEX IF NOT EXISTS idx_sesiones_abiertas ON sesiones (id_cliente) WHERE cerrada_en IS NULL;

-- =====================================================================
-- Códigos de rescate del administrador del almacén (recuperación de contraseña, nivel 3)
-- Solo queda CONSTANCIA de que se emitió uno (quién, para qué equipo y usuario, cuándo vence). El código NO se guarda.
-- =====================================================================
CREATE TABLE IF NOT EXISTS codigos_recuperacion (
    id             BIGSERIAL PRIMARY KEY,
    id_cliente     INT NOT NULL REFERENCES clientes(id_cliente) ON DELETE CASCADE,
    hardware_id    TEXT NOT NULL,
    nombre_equipo  TEXT,
    usuario        TEXT NOT NULL,
    jti            TEXT NOT NULL UNIQUE,
    emitido_en     TIMESTAMPTZ NOT NULL DEFAULT now(),
    expira_en      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_codigos_recuperacion_cliente ON codigos_recuperacion (id_cliente, emitido_en DESC);

-- =====================================================================
-- Licencia vitalicia y dias de trabajo sin conexion POR CLIENTE (migracion aditiva; segura de repetir)
--   tipo         : 'CUOTA' (comportamiento de siempre) | 'VITALICIA' (la fecha de corte no se usa)
--   dias_offline : dias que el programa puede trabajar sin hablar con este servidor, contados desde la
--                  ultima verificacion correcta. Reemplaza a la variable de entorno HORAS_OFFLINE.
--                  Los clientes existentes quedan con 3 dias (= las 72 h de antes).
-- =====================================================================
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'CUOTA';
ALTER TABLE clientes ADD COLUMN IF NOT EXISTS dias_offline INT NOT NULL DEFAULT 3;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clientes_tipo_check') THEN
    ALTER TABLE clientes ADD CONSTRAINT clientes_tipo_check CHECK (tipo IN ('CUOTA','VITALICIA'));
  END IF;
  -- Limite: 1 a 36500 dias (100 años = "sin vencimiento" practico). La primera version lo limitaba a 365,
  -- asi que se reemplaza la restriccion si ya existia con el limite viejo.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clientes_dias_offline_check'
               AND pg_get_constraintdef(oid) NOT LIKE '%36500%') THEN
    ALTER TABLE clientes DROP CONSTRAINT clientes_dias_offline_check;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'clientes_dias_offline_check') THEN
    ALTER TABLE clientes ADD CONSTRAINT clientes_dias_offline_check CHECK (dias_offline >= 1 AND dias_offline <= 36500);
  END IF;
END $$;
