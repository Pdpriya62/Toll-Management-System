-- Mock FASTag: one prepaid wallet per vehicle, debited at the lane, refunded if the transaction is voided.
CREATE TABLE fastag_wallets (
  id SERIAL PRIMARY KEY,
  vehicle_number VARCHAR(20) UNIQUE NOT NULL,
  tag_id VARCHAR(30) UNIQUE NOT NULL,
  balance DECIMAL(12,2) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP DEFAULT NOW()
);

ALTER TABLE transactions ADD COLUMN fastag_wallet_id INTEGER REFERENCES fastag_wallets(id);
