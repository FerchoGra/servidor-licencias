const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');

// Las columnas DATE se devuelven como texto 'AAAA-MM-DD' (evita problemas de zona horaria)
types.setTypeParser(1082, (v) => v);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
  max: 5,
});

async function iniciar() {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
  await pool.query(sql);
  await pool.query("DELETE FROM log_verificaciones WHERE fecha < now() - interval '90 days'");
  await pool.query("DELETE FROM sesiones WHERE ultimo_latido < now() - interval '30 days'");
}

module.exports = { pool, iniciar };
