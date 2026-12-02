import { Router } from 'express';
import { query, getClient } from '../config/db.js';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { logAudit } from '../services/audit.js';

const router = Router();
const supervisor = [authMiddleware, roleMiddleware('supervisor')];
const tagId = (v) => typeof v === 'string' && /^[A-Za-z0-9-]{6,30}$/.test(v);
const money = (v) => Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 100000;

router.get('/', ...supervisor, async (req, res) => {
  try {
    res.json((await query('SELECT * FROM fastag_wallets ORDER BY vehicle_number')).rows);
  } catch (err) {
    console.error('List FASTag error:', err);
    res.status(500).json({ error: 'Failed to fetch FASTag wallets' });
  }
});

// Issue a tag (mock bank): one wallet per vehicle.
router.post('/', ...supervisor, validate({ vehicleNumber: [rules.plate, true], tagId: [tagId, true], balance: [money, false] }), async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query(
      'INSERT INTO fastag_wallets (vehicle_number, tag_id, balance) VALUES ($1, $2, $3) RETURNING *',
      [req.body.vehicleNumber, req.body.tagId.toUpperCase(), Number(req.body.balance || 0)]
    );
    await logAudit(client, 'fastag_wallets', result.rows[0].id, 'CREATE', null, result.rows[0], req.user.id);
    await client.query('COMMIT');
    res.status(201).json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: 'Vehicle or tag already has a wallet' });
    console.error('Create FASTag error:', err);
    res.status(500).json({ error: 'Failed to create FASTag wallet' });
  } finally {
    client.release();
  }
});

router.post('/:id/topup', ...supervisor, validate({ id: [rules.id, true] }, 'params'), validate({ amount: [rules.fee, true] }), async (req, res) => {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const result = await client.query('UPDATE fastag_wallets SET balance = balance + $2 WHERE id = $1 RETURNING *', [req.params.id, Number(req.body.amount)]);
    if (!result.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Wallet not found' });
    }
    await logAudit(client, 'fastag_wallets', req.params.id, 'TOPUP', null, { ...result.rows[0], amount: Number(req.body.amount) }, req.user.id);
    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Top up FASTag error:', err);
    res.status(500).json({ error: 'Failed to top up' });
  } finally {
    client.release();
  }
});

export default router;
