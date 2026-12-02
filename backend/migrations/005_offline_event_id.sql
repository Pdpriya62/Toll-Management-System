-- Offline replay: each lane event has a unique id so replaying a queue twice cannot double-record.
ALTER TABLE transactions ADD COLUMN event_id UUID UNIQUE;
