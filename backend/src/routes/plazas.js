import { Router } from 'express';
import { query, getClient } from '../config/db.js';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { logAudit } from '../services/audit.js';

const router = Router();
const supervisor = [authMiddleware, roleMiddleware('supervisor')];
const plazaCode = (v) => typeof v === 'string' && /^[A-Z0-9_-]{2,20}$/.test(v);
const laneStatus = (v) => ['OPEN', 'CLOSED'].includes(v);

// Runs fn(client) in a transaction; fn returns [status, body].
async function inTransaction(res, label, fn) {
  const client = await getClient();
  try {
    await client.query('BEGIN');
    const [status, body] = await fn(client);
    await client.query(status < 400 ? 'COMMIT' : 'ROLLBACK');
    res.status(status).json(body);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') return res.status(409).json({ error: `${label} already exists` });
    if (err.code === '23503') return res.status(404).json({ error: 'Plaza not found' });
    console.error(`${label} error:`, err);
    res.status(500).json({ error: `Failed to save ${label.toLowerCase()}` });
  } finally {
    client.release();
  }
}

// Plazas with their lanes, for selectors and the management page.
router.get('/', authMiddleware, async (req, res) => {
  try {
    const result = await query(
      `SELECT p.*, COALESCE(json_agg(l.* ORDER BY l.lane_number) FILTER (WHERE l.id IS NOT NULL), '[]') AS lanes
       FROM plazas p LEFT JOIN lanes l ON l.plaza_id = p.id
       GROUP BY p.id ORDER BY p.id`
    );
    res.json(result.rows);
  } catch (err) {
    console.error('List plazas error:', err);
    res.status(500).json({ error: 'Failed to fetch plazas' });
  }
});

router.post('/', ...supervisor, validate({ name: [rules.text(100), true], code: [plazaCode, true] }), (req, res) =>
  inTransaction(res, 'Plaza', async (client) => {
    const result = await client.query('INSERT INTO plazas (name, code) VALUES ($1, $2) RETURNING *', [req.body.name.trim(), req.body.code]);
    await logAudit(client, 'plazas', result.rows[0].id, 'CREATE', null, result.rows[0], req.user.id);
    return [201, result.rows[0]];
  }));

router.patch('/:id', ...supervisor, validate({ id: [rules.id, true] }, 'params'), validate({ name: [rules.text(100), true] }), (req, res) =>
  inTransaction(res, 'Plaza', async (client) => {
    const old = await client.query('SELECT * FROM plazas WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!old.rows[0]) return [404, { error: 'Plaza not found' }];
    const result = await client.query('UPDATE plazas SET name = $2 WHERE id = $1 RETURNING *', [req.params.id, req.body.name.trim()]);
    await logAudit(client, 'plazas', req.params.id, 'UPDATE', old.rows[0], result.rows[0], req.user.id);
    return [200, result.rows[0]];
  }));

router.post('/:id/lanes', ...supervisor, validate({ id: [rules.id, true] }, 'params'), validate({ laneNumber: [rules.id, true] }), (req, res) =>
  inTransaction(res, 'Lane', async (client) => {
    const result = await client.query('INSERT INTO lanes (plaza_id, lane_number) VALUES ($1, $2) RETURNING *', [req.params.id, req.body.laneNumber]);
    await logAudit(client, 'lanes', result.rows[0].id, 'CREATE', null, result.rows[0], req.user.id);
    return [201, result.rows[0]];
  }));

router.patch('/lanes/:laneId', ...supervisor, validate({ laneId: [rules.id, true] }, 'params'), validate({ status: [laneStatus, true] }), (req, res) =>
  inTransaction(res, 'Lane', async (client) => {
    const old = await client.query('SELECT * FROM lanes WHERE id = $1 FOR UPDATE', [req.params.laneId]);
    if (!old.rows[0]) return [404, { error: 'Lane not found' }];
    const result = await client.query('UPDATE lanes SET status = $2 WHERE id = $1 RETURNING *', [req.params.laneId, req.body.status]);
    await logAudit(client, 'lanes', req.params.laneId, 'UPDATE', old.rows[0], result.rows[0], req.user.id);
    return [200, result.rows[0]];
  }));

export default router;
