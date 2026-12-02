import { Router } from 'express';
import { query, getClient } from '../config/db.js';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { logAudit } from '../services/audit.js';
import { today } from '../config/time.js';

const router = Router();
const supervisor = [authMiddleware, roleMiddleware('supervisor')];
const amount = (v) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) < 100000;

router.get('/', ...supervisor, async (req, res) => {
  try {
    const result = await query(
      `SELECT mp.*, p.code AS plaza_code, CURRENT_DATE BETWEEN mp.valid_from AND mp.valid_to AND mp.active AS valid_now
       FROM monthly_passes mp JOIN plazas p ON p.id = mp.plaza_id ORDER BY mp.valid_to DESC, mp.id DESC`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List passes error:', err);
    res.status(500).json({ error: 'Failed to fetch passes' });
  }
});

// Sell a pass. Default validity: today plus 30 days.
router.post('/', ...supervisor, validate({
  vehicleNumber: [rules.plate, true],
  vehicleClass: [rules.vehicleClass, true],
  plazaId: [rules.id, true],
  validFrom: [rules.date, false],
  validTo: [rules.date, false],
  amount: [amount, false],
}), async (req, res) => {
  const { vehicleNumber, vehicleClass, plazaId } = req.body;
  const validFrom = req.body.validFrom || today();
  const validTo = req.body.validTo || new Date(Date.parse(validFrom) + 29 * 86400000).toISOString().slice(0, 10);
  if (validTo < validFrom) return res.status(400).json({ error: 'validTo is before validFrom' });
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      `INSERT INTO monthly_passes (vehicle_number, vehicle_class, plaza_id, valid_from, valid_to, amount)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [vehicleNumber, vehicleClass, plazaId, validFrom, validTo, Number(req.body.amount || 0)]
    );
    await logAudit(client, 'monthly_passes', result.rows[0].id, 'CREATE', null, result.rows[0], req.user.id);
    await client.query('COMMIT');
    res.status(201).json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23503') return res.status(404).json({ error: 'Plaza not found' });
    console.error('Create pass error:', err);
    res.status(500).json({ error: 'Failed to create pass' });
  } finally {
    client.release();
  }
});

router.post('/:id/deactivate', ...supervisor, validate({ id: [rules.id, true] }, 'params'), async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query('UPDATE monthly_passes SET active = false WHERE id = $1 RETURNING *', [req.params.id]);
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Pass not found' });
    }
    await logAudit(client, 'monthly_passes', req.params.id, 'DEACTIVATE', null, result.rows[0], req.user.id);
    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Deactivate pass error:', err);
    res.status(500).json({ error: 'Failed to deactivate pass' });
  } finally {
    client.release();
  }
});

export default router;
