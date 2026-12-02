import { Router } from 'express';
import { query } from '../config/db.js';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { emitSupervisorEvent } from '../sockets/lane.js';

const router = Router();
export const OFFLINE_AFTER_SECONDS = 30;
const deviceId = (v) => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,50}$/.test(v);
const deviceType = (v) => ['CAMERA', 'RFID', 'BARRIER', 'CONTROLLER'].includes(v);
const deviceStatus = (v) => ['OK', 'DEGRADED', 'FAULT'].includes(v);
const withOnline = `*, last_seen > NOW() - INTERVAL '${OFFLINE_AFTER_SECONDS} seconds' AS online`;

// Lane devices (simulator, lane PC) post a heartbeat every few seconds.
router.post('/heartbeat', authMiddleware, roleMiddleware('operator', 'supervisor'), validate({
  deviceId: [deviceId, true],
  type: [deviceType, true],
  laneId: [rules.id, true],
  status: [deviceStatus, false],
  detail: [rules.text(200), false],
}), async (req, res) => {
  try {
    const { deviceId: id, type, laneId, status = 'OK', detail = null } = req.body;
    const result = await query(
      `INSERT INTO devices (id, device_type, lane_id, status, detail, last_seen) VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (id) DO UPDATE SET device_type = $2, lane_id = $3, status = $4, detail = $5, last_seen = NOW()
       RETURNING ${withOnline}`,
      [id, type, laneId, status, detail]
    );
    emitSupervisorEvent('device_heartbeat', result.rows[0]);
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === '23503') return res.status(404).json({ error: 'Lane not found' });
    console.error('Heartbeat error:', err);
    res.status(500).json({ error: 'Failed to record heartbeat' });
  }
});

router.get('/', authMiddleware, roleMiddleware('supervisor'), async (req, res) => {
  try {
    const result = await query(`SELECT ${withOnline} FROM devices ORDER BY lane_id, id`);
    res.json(result.rows);
  } catch (err) {
    console.error('List devices error:', err);
    res.status(500).json({ error: 'Failed to fetch devices' });
  }
});

export default router;
