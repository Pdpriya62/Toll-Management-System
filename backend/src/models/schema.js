import bcrypt from 'bcryptjs';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { query, getClient } from '../config/db.js';

// Applies backend/migrations/*.sql in name order, each once, each in its own transaction.
// shortcut: forward-only (no down migrations); add them if rollbacks are ever needed.
const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url));
const MIGRATION_LOCK = 72_101; // pg_advisory_xact_lock key: one migrator at a time

export async function initSchema() {
  await query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMP DEFAULT NOW())');
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();

  for (const name of files) {
    const client = await getClient();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name]);
      if (done.rows.length) {
        await client.query('ROLLBACK');
        continue;
      }
      await client.query(await readFile(MIGRATIONS_DIR + name, 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      await client.query('COMMIT');
      console.log('Applied migration', name);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${name} failed: ${err.message}`);
    } finally {
      client.release();
    }
  }
}

export async function seedData() {
  const plazaRes = await query(`INSERT INTO plazas (name, code) VALUES ('Main Plaza', 'MP01') ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`);
  const plazaId = plazaRes.rows[0].id;

  await query(`INSERT INTO lanes (plaza_id, lane_number) VALUES ($1, 1) ON CONFLICT (plaza_id, lane_number) DO NOTHING`, [plazaId]);

  const rateClasses = [
    { vehicle_class: 'CAR', fee: 50.00 },
    { vehicle_class: 'LCV', fee: 75.00 },
    { vehicle_class: 'TRUCK', fee: 120.00 },
    { vehicle_class: 'BUS', fee: 150.00 },
    { vehicle_class: 'TWO_WHEELER', fee: 25.00 },
  ];

  for (const rc of rateClasses) {
    await query(
      `INSERT INTO rate_cards (plaza_id, vehicle_class, fee) VALUES ($1, $2, $3) ON CONFLICT (plaza_id, vehicle_class, effective_from) DO NOTHING`,
      [plazaId, rc.vehicle_class, rc.fee]
    );
  }

  // Default logins (dev only): supervisor/admin123, operator/op123
  const users = [
    { username: 'supervisor', password: 'admin123', role: 'supervisor', full_name: 'System Supervisor' },
    { username: 'operator', password: 'op123', role: 'operator', full_name: 'Lane Operator' },
  ];
  for (const u of users) {
    await query(
      `INSERT INTO users (username, password_hash, role, full_name, plaza_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (username) DO NOTHING`,
      [u.username, await bcrypt.hash(u.password, 10), u.role, u.full_name, plazaId]
    );
  }

  // Opt-in demo vehicles. Plates come from scripts/synth_plates.py (default seed), so they are fake
  // and the simulator in PLATE_IMAGES mode can hit them.
  if (process.env.SEED_DEMO === 'true') {
    await query(`INSERT INTO blacklist (vehicle_number, reason) VALUES ('DL90TM2737', 'Demo: reported stolen') ON CONFLICT (vehicle_number) DO NOTHING`);
    await query(`INSERT INTO exempt_vehicles (vehicle_number, reason) VALUES ('GJ29A8807', 'Demo: ambulance') ON CONFLICT (vehicle_number) DO NOTHING`);
  }

  console.log('Seed data inserted');
}