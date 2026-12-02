-- Monthly passes (free passage at one plaza for one class) and 24-hour return journeys (50% fare).
CREATE TABLE monthly_passes (
  id SERIAL PRIMARY KEY,
  vehicle_number VARCHAR(20) NOT NULL,
  vehicle_class VARCHAR(30) NOT NULL,
  plaza_id INTEGER NOT NULL REFERENCES plazas(id),
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL CHECK (valid_to >= valid_from),
  amount DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP DEFAULT NOW()
);
CREATE INDEX idx_monthly_passes_lookup ON monthly_passes(vehicle_number, plaza_id);

ALTER TABLE transactions DROP CONSTRAINT IF EXISTS transactions_payment_mode_check;
ALTER TABLE transactions ADD CONSTRAINT transactions_payment_mode_check
  CHECK (payment_mode IN ('CASH', 'QR', 'FASTAG', 'EXEMPT', 'PASS'));

-- A return trip points at the trip it returns; each trip can be returned once.
ALTER TABLE transactions ADD COLUMN return_of_id INTEGER UNIQUE REFERENCES transactions(id);
