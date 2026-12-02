import pg from 'pg';
import dotenv from 'dotenv';
import { TZ } from './time.js';

dotenv.config();

const { Pool } = pg;

export const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'tollease',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
  // NOW() and CURRENT_DATE follow the business timezone, not the server's.
  options: `-c timezone=${TZ}`,
});

// Without this, Postgres restarting kills idle clients and the unhandled 'error' event crashes Node.
pool.on('error', (err) => console.error('Idle DB client error:', err.message));

export async function query(text, params) {
  const start = Date.now();
  const res = await pool.query(text, params);
  const duration = Date.now() - start;
  console.log('Executed query', { text: text.substring(0, 100), duration, rows: res.rowCount });
  return res;
}

export async function getClient() {
  return pool.connect();
}