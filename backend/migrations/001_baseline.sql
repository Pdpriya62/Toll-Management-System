-- Baseline: the schema as it was when migrations were introduced.
-- Idempotent, so databases created by the old startup script adopt it cleanly.

CREATE TABLE IF NOT EXISTS plazas (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  code VARCHAR(20) UNIQUE NOT NULL,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS lanes (
  id SERIAL PRIMARY KEY,
  plaza_id INTEGER REFERENCES plazas(id),
  lane_number INTEGER NOT NULL,
  status VARCHAR(20) DEFAULT 'OPEN',
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE (plaza_id, lane_number)
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role VARCHAR(20) NOT NULL CHECK (role IN ('operator', 'supervisor')),
  full_name VARCHAR(100),
  plaza_id INTEGER REFERENCES plazas(id),
  lane_id INTEGER REFERENCES lanes(id),
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS shifts (
  id SERIAL PRIMARY KEY,
  plaza_id INTEGER REFERENCES plazas(id),
  operator_id INTEGER REFERENCES users(id),
  lane_id INTEGER REFERENCES lanes(id),
  declared_cash DECIMAL(12,2) DEFAULT 0,
  system_cash DECIMAL(12,2) DEFAULT 0,
  declared_qr DECIMAL(12,2) DEFAULT 0,
  system_qr DECIMAL(12,2) DEFAULT 0,
  started_at TIMESTAMP DEFAULT NOW(),
  ended_at TIMESTAMP,
  status VARCHAR(20) DEFAULT 'open' CHECK (status IN ('open', 'closed', 'reconciled'))
);

CREATE TABLE IF NOT EXISTS rate_cards (
  id SERIAL PRIMARY KEY,
  plaza_id INTEGER REFERENCES plazas(id),
  vehicle_class VARCHAR(30) NOT NULL,
  fee DECIMAL(10,2) NOT NULL,
  effective_from DATE DEFAULT CURRENT_DATE,
  effective_to DATE,
  created_at TIMESTAMP DEFAULT NOW(),
  UNIQUE (plaza_id, vehicle_class, effective_from)
);

CREATE TABLE IF NOT EXISTS transactions (
  id SERIAL PRIMARY KEY,
  plaza_id INTEGER REFERENCES plazas(id),
  lane_id INTEGER REFERENCES lanes(id),
  vehicle_class VARCHAR(30) NOT NULL,
  vehicle_number VARCHAR(20),
  fee DECIMAL(10,2) NOT NULL,
  payment_mode VARCHAR(20) DEFAULT 'CASH' CHECK (payment_mode IN ('CASH', 'QR', 'FASTAG', 'EXEMPT')),
  status VARCHAR(30) NOT NULL DEFAULT 'INITIATED' CHECK (status IN ('INITIATED', 'VALIDATED', 'AUTHORIZED', 'COMPLETED', 'SETTLED', 'EXCEPTION', 'VOIDED')),
  evidence_ref VARCHAR(100),
  operator_id INTEGER REFERENCES users(id),
  supervisor_id INTEGER REFERENCES users(id),
  shift_id INTEGER REFERENCES shifts(id),
  initiated_at TIMESTAMP DEFAULT NOW(),
  validated_at TIMESTAMP,
  authorized_at TIMESTAMP,
  completed_at TIMESTAMP,
  settled_at TIMESTAMP,
  updated_at TIMESTAMP DEFAULT NOW()
);

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS exception_reason TEXT;

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  entity_type VARCHAR(50) NOT NULL,
  entity_id BIGINT NOT NULL,
  action VARCHAR(20) NOT NULL,
  old_data JSONB,
  new_data JSONB,
  user_id INTEGER REFERENCES users(id),
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS blacklist (
  id SERIAL PRIMARY KEY,
  vehicle_number VARCHAR(20) UNIQUE NOT NULL,
  reason TEXT,
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS exempt_vehicles (
  id SERIAL PRIMARY KEY,
  vehicle_number VARCHAR(20) UNIQUE NOT NULL,
  reason TEXT,
  active BOOLEAN DEFAULT true,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Append-only audit log. A superuser can still drop the trigger; this stops app bugs, not a DB admin.
CREATE OR REPLACE FUNCTION audit_log_is_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only (% blocked)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE TRIGGER audit_log_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_is_append_only();
CREATE OR REPLACE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();

CREATE INDEX IF NOT EXISTS idx_transactions_lane_time ON transactions(lane_id, initiated_at);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON transactions(status);
CREATE INDEX IF NOT EXISTS idx_audit_log_entity ON audit_log(entity_type, entity_id);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift_per_operator ON shifts(operator_id) WHERE status = 'open';
