import { Router } from 'express';
import { authMiddleware, roleMiddleware } from '../middleware/auth.js';
import { transitionTransaction } from '../services/fee.js';
import { emitLaneEvent } from '../sockets/lane.js';

const router = Router();

router.patch('/:id/transition', authMiddleware, roleMiddleware('operator', 'supervisor'), async (req, res) => {
  try {
    const { id } = req.params;
    const { status, evidenceRef } = req.body;
    if (!status) return res.status(400).json({ error: 'status required' });

    const transaction = await transitionTransaction(id, status, req.user.id, evidenceRef);
    emitLaneEvent(transaction.lane_id, 'transaction_updated', transaction);
    res.json(transaction);
  } catch (err) {
    console.error('Transition error:', err);
    res.status(400).json({ error: err.message });
  }
});

export default router;
