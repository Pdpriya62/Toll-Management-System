-- Lane devices report heartbeats; a device is offline when its last heartbeat is older than 30 s.
CREATE TABLE devices (
  id VARCHAR(50) PRIMARY KEY,
  device_type VARCHAR(20) NOT NULL CHECK (device_type IN ('CAMERA', 'RFID', 'BARRIER', 'CONTROLLER')),
  lane_id INTEGER REFERENCES lanes(id),
  status VARCHAR(20) NOT NULL DEFAULT 'OK' CHECK (status IN ('OK', 'DEGRADED', 'FAULT')),
  detail TEXT,
  last_seen TIMESTAMP NOT NULL DEFAULT NOW()
);
