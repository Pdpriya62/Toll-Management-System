import { Router } from 'express';
import { query, getClient } from '../config/db.js';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { logAudit } from '../services/audit.js';

const router = Router();

router.post('/open', authMiddleware, roleMiddleware('operator'), validate({ laneId: [rules.id, true] }), async (req, res) => {
  const { laneId } = req.body;

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO shifts (plaza_id, operator_id, lane_id)
       VALUES ((SELECT plaza_id FROM lanes WHERE id = $2), $1, $2) RETURNING *`,
      [req.user.id, laneId]
    );
    await logAudit(client, 'shifts', result.rows[0].id, 'OPEN', null, result.rows[0], req.user.id);
    await client.query('COMMIT');
    res.status(201).json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    // 23505: unique index one_open_shift_per_operator
    if (err.code === '23505') return res.status(409).json({ error: 'You already have an open shift' });
    console.error('Open shift error:', err);
    res.status(500).json({ error: 'Failed to open shift' });
  } finally {
    client.release();
  }
});

router.get('/current', authMiddleware, roleMiddleware('operator'), async (req, res) => {
  try {
    const result = await query(`SELECT * FROM shifts WHERE operator_id = $1 AND status = 'open'`, [req.user.id]);
    res.json(result.rows[0] || null);
  } catch (err) {
    console.error('Current shift error:', err);
    res.status(500).json({ error: 'Failed to fetch shift' });
  }
});

router.post('/:id/close', authMiddleware, roleMiddleware('operator', 'supervisor'), validate({ id: [rules.id, true] }, 'params'), async (req, res) => {
  const declaredCash = Number(req.body.declaredCash);
  const declaredQr = Number(req.body.declaredQr ?? 0);
  if (!Number.isFinite(declaredCash) || declaredCash < 0 || !Number.isFinite(declaredQr) || declaredQr < 0) {
    return res.status(400).json({ error: 'declaredCash (and optional declaredQr) must be non-negative numbers' });
  }

  const client = await getClient();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM shifts WHERE id = $1 FOR UPDATE', [req.params.id]);
    const shift = current.rows[0];
    if (!shift) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Shift not found' });
    }
    if (req.user.role === 'operator' && shift.operator_id !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Not your shift' });
    }
    if (shift.status !== 'open') {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Shift is already ${shift.status}` });
    }

    // System totals: every non-voided transaction booked to this shift.
    const result = await client.query(
      `UPDATE shifts SET
         declared_cash = $2,
         declared_qr = $3,
         system_cash = (SELECT COALESCE(SUM(fee), 0) FROM transactions WHERE shift_id = $1 AND payment_mode = 'CASH' AND status <> 'VOIDED'),
         system_qr = (SELECT COALESCE(SUM(fee), 0) FROM transactions WHERE shift_id = $1 AND payment_mode = 'QR' AND status <> 'VOIDED'),
         ended_at = NOW(),
         status = 'closed'
       WHERE id = $1 RETURNING *`,
      [shift.id, declaredCash, declaredQr]
    );
    const closed = result.rows[0];
    await logAudit(client, 'shifts', shift.id, 'CLOSE', shift, closed, req.user.id);
    await client.query('COMMIT');

    res.json({
      ...closed,
      cash_variance: Number(closed.declared_cash) - Number(closed.system_cash),
      qr_variance: Number(closed.declared_qr) - Number(closed.system_qr),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Close shift error:', err);
    res.status(500).json({ error: 'Failed to close shift' });
  } finally {
    client.release();
  }
});

export default router;
