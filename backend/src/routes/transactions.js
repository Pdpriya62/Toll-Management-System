import { Router } from 'express';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { validate, rules } from '../middleware/validate.js';
import { transitionTransaction, getTransactions } from '../services/fee.js';
import { emitLaneEvent } from '../sockets/lane.js';

const router = Router();

// All lanes, newest first. Used by the supervisor exceptions list.
router.get('/', authMiddleware, roleMiddleware('supervisor'), validate({ status: [rules.status, false] }, 'query'), async (req, res) => {
  try {
    res.json(await getTransactions({ status: req.query.status, limit: 100 }));
  } catch (err) {
    console.error('List transactions error:', err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

router.patch('/:id/transition', authMiddleware, roleMiddleware('operator', 'supervisor'),
  validate({ id: [rules.id, true] }, 'params'),
  validate({ status: [rules.status, true], evidenceRef: [rules.text(100), false] }),
  async (req, res) => {
  try {
    const { id } = req.params;
    const { status, evidenceRef } = req.body;

    const transaction = await transitionTransaction(id, status, req.user.id, evidenceRef, req.user.role);
    emitLaneEvent(transaction.lane_id, 'transaction_updated', transaction);
    res.json(transaction);
  } catch (err) {
    console.error('Transition error:', err);
    res.status(400).json({ error: err.message });
  }
});

export default router;
