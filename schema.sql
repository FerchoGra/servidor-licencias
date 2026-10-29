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
