import { Router } from 'express';
import { query, getClient } from '../config/db.js';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { calculateFee, processTransaction, getTransactions, getDailySummary } from '../services/fee.js';
import { emitLaneEvent } from '../sockets/lane.js';
import { today } from '../config/time.js';

const router = Router();

async function lookupVehicle(vehicleNumber) {
  const [blacklist, exempt] = await Promise.all([
    query('SELECT * FROM blacklist WHERE vehicle_number = $1 AND active = true', [vehicleNumber]),
    query('SELECT * FROM exempt_vehicles WHERE vehicle_number = $1 AND active = true', [vehicleNumber]),
  ]);
  return { blacklist: blacklist.rows[0], exempt: exempt.rows[0] };
}

router.post('/event', authMiddleware, roleMiddleware('operator'), validate({
  laneId: [rules.id, true],
  vehicleClass: [rules.vehicleClass, true],
  vehicleNumber: [rules.plate, false],
  paymentMode: [rules.paymentMode, false],
  evidenceRef: [rules.text(100), false],
}), async (req, res) => {
  try {
    const { laneId, vehicleClass, vehicleNumber, evidenceRef } = req.body;
    const operatorId = req.user.id;
    const lane = (await query('SELECT status FROM lanes WHERE id = $1', [laneId])).rows[0];
    if (!lane) return res.status(404).json({ error: 'Lane not found' });
    if (lane.status !== 'OPEN') return res.status(409).json({ error: 'Lane is closed' });

    let paymentMode = req.body.paymentMode || 'CASH';
    let fee = await calculateFee(laneId, vehicleClass);
    let status = 'INITIATED';
    let exceptionReason = null;

    // Listed exempt vehicles pass free; EXEMPT is refused for anyone else.
    // A blacklisted vehicle is recorded straight into EXCEPTION for a supervisor to resolve.
    const { blacklist, exempt } = vehicleNumber ? await lookupVehicle(vehicleNumber) : {};
    if (exempt) {
      paymentMode = 'EXEMPT';
      fee = 0;
    } else if (paymentMode === 'EXEMPT') {
      return res.status(400).json({ error: 'Only vehicles on the exempt list can pass as EXEMPT' });
    }
    if (paymentMode === 'FASTAG' && !vehicleNumber) {
      return res.status(400).json({ error: 'FASTag payment needs the vehicle number' });
    }
    if (blacklist) {
      status = 'EXCEPTION';
      exceptionReason = `Blacklisted: ${blacklist.reason || 'no reason given'}`;
    }

    const transaction = await processTransaction({
      laneId,
      vehicleClass,
      vehicleNumber,
      fee,
      paymentMode,
      evidenceRef,
      operatorId,
      status,
      exceptionReason,
    });

    emitLaneEvent(laneId, 'transaction_created', transaction);
    res.status(201).json(transaction);
  } catch (err) {
    if (err.message?.startsWith('No rate card') || err.code === 'FASTAG_DECLINED') return res.status(400).json({ error: err.message });
    console.error('Lane event error:', err);
    res.status(500).json({ error: 'Failed to process lane event' });
  }
});

router.get('/:laneId/status', authMiddleware, validate({ laneId: [rules.id, true] }, 'params'), async (req, res) => {
  try {
    const { laneId } = req.params;
    const lane = await query(
      `SELECT l.*, p.code as plaza_code FROM lanes l JOIN plazas p ON l.plaza_id = p.id WHERE l.id = $1`,
      [laneId]
    );
    if (!lane.rows[0]) return res.status(404).json({ error: 'Lane not found' });

    const counts = await query(
      `SELECT status, COUNT(*) as count FROM transactions WHERE lane_id = $1 AND DATE(initiated_at) = CURRENT_DATE GROUP BY status`,
      [laneId]
    );

    res.json({ lane: lane.rows[0], todayCounts: counts.rows });
  } catch (err) {
    console.error('Lane status error:', err);
    res.status(500).json({ error: 'Failed to fetch lane status' });
  }
});

router.get('/:laneId/transactions', authMiddleware, validate({ laneId: [rules.id, true] }, 'params'), validate({ status: [rules.status, false], fromDate: [rules.date, false], toDate: [rules.date, false] }, 'query'), async (req, res) => {
  try {
    const { laneId } = req.params;
    const transactions = await getTransactions({
      laneId,
      status: req.query.status,
      fromDate: req.query.fromDate,
      toDate: req.query.toDate,
      limit: parseInt(req.query.limit) || 50,
      offset: parseInt(req.query.offset) || 0,
    });
    res.json(transactions);
  } catch (err) {
    console.error('Transactions error:', err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

router.get('/:laneId/summary', authMiddleware, validate({ laneId: [rules.id, true] }, 'params'), validate({ date: [rules.date, false] }, 'query'), async (req, res) => {
  try {
    const { laneId } = req.params;
    const summary = await getDailySummary(laneId, req.query.date || today());
    res.json(summary);
  } catch (err) {
    console.error('Summary error:', err);
    res.status(500).json({ error: 'Failed to fetch summary' });
  }
});

router.get('/check/vehicle', authMiddleware, roleMiddleware('operator'), validate({ vehicleNumber: [rules.plate, true] }, 'query'), async (req, res) => {
  try {
    const { vehicleNumber } = req.query;

    const { blacklist, exempt } = await lookupVehicle(vehicleNumber);
    res.json({
      vehicleNumber,
      blacklisted: Boolean(blacklist),
      blacklistReason: blacklist?.reason,
      exempt: Boolean(exempt),
      exemptReason: exempt?.reason,
    });
  } catch (err) {
    console.error('Vehicle check error:', err);
    res.status(500).json({ error: 'Failed to check vehicle' });
  }
});

router.get('/audit/:entityType/:entityId', authMiddleware, roleMiddleware('supervisor'), validate({ entityType: [rules.text(50), true], entityId: [rules.id, true] }, 'params'), async (req, res) => {
  try {
    const { entityType, entityId } = req.params;
    const result = await query(
      `SELECT al.*, u.username FROM audit_log al
       LEFT JOIN users u ON al.user_id = u.id
       WHERE al.entity_type = $1 AND al.entity_id = $2
       ORDER BY al.created_at DESC LIMIT 100`,
      [entityType, entityId]
    );
    res.json(result.rows);
  } catch (err) {
    console.error('Audit log error:', err);
    res.status(500).json({ error: 'Failed to fetch audit log' });
  }
});

export default router;