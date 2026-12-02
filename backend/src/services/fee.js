import { query, getClient } from '../config/db.js';
import { logAudit } from './audit.js';

const TRANSITIONS = {
  INITIATED: ['VALIDATED', 'VOIDED'],
  VALIDATED: ['AUTHORIZED', 'VOIDED'],
  AUTHORIZED: ['COMPLETED', 'VOIDED'],
  COMPLETED: ['SETTLED', 'EXCEPTION'],
  SETTLED: [],
  EXCEPTION: ['SETTLED', 'VOIDED'],
  VOIDED: [],
};

export async function calculateFee(laneId, vehicleClass) {
  const result = await query(
    `SELECT fee FROM rate_cards
     WHERE plaza_id = (SELECT plaza_id FROM lanes WHERE id = $1)
       AND vehicle_class = $2
       AND effective_from <= CURRENT_DATE
       AND (effective_to IS NULL OR effective_to >= CURRENT_DATE)
     ORDER BY effective_from DESC LIMIT 1`,
    [laneId, vehicleClass]
  );

  if (!result.rows[0]) {
    throw new Error(`No rate card found for vehicle class ${vehicleClass} on lane ${laneId}`);
  }

  return parseFloat(result.rows[0].fee);
}

export async function processTransaction({ laneId, vehicleClass, vehicleNumber, fee, paymentMode, evidenceRef, operatorId, status = 'INITIATED', exceptionReason = null, returnOfId = null, eventId = null, initiatedAt = null }) {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    // FASTag: debit the wallet in the same DB transaction. Blacklist hits (EXCEPTION) are not charged.
    let wallet = null;
    if (paymentMode === 'FASTAG' && status === 'INITIATED' && fee > 0) {
      const debit = await client.query(
        `UPDATE fastag_wallets SET balance = balance - $2
         WHERE vehicle_number = $1 AND active AND balance >= $2 RETURNING *`,
        [vehicleNumber, fee]
      );
      wallet = debit.rows[0];
      if (!wallet) throw Object.assign(new Error('FASTag declined: no active tag or balance too low. Collect CASH or QR.'), { code: 'FASTAG_DECLINED' });
    }

    const result = await client.query(
      `INSERT INTO transactions (plaza_id, lane_id, vehicle_class, vehicle_number, fee, payment_mode, evidence_ref, operator_id, shift_id, status, exception_reason, fastag_wallet_id, return_of_id, event_id, initiated_at)
       VALUES ((SELECT plaza_id FROM lanes WHERE id = $1), $1, $2, $3, $4, $5, $6, $7, (SELECT id FROM shifts WHERE operator_id = $7 AND status = 'open'), $8, $9, $10, $11, $12, COALESCE($13::timestamptz AT TIME ZONE current_setting('TimeZone'), NOW()))
       RETURNING *`,
      [laneId, vehicleClass, vehicleNumber, fee, paymentMode, evidenceRef, operatorId, status, exceptionReason, wallet?.id ?? null, returnOfId, eventId, initiatedAt]
    );

    const transaction = result.rows[0];

    await logAudit(client, 'transactions', transaction.id, 'CREATE', null, transaction, operatorId);
    if (wallet) await logAudit(client, 'fastag_wallets', wallet.id, 'DEBIT', null, { ...wallet, amount: fee, transaction_id: transaction.id }, operatorId);

    await client.query('COMMIT');
    return transaction;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function transitionTransaction(transactionId, newStatus, userId, evidenceRef = null, role = null) {
  const client = await getClient();
  try {
    await client.query('BEGIN');

    const current = await client.query('SELECT * FROM transactions WHERE id = $1 FOR UPDATE', [transactionId]);
    if (!current.rows[0]) {
      throw new Error('Transaction not found');
    }

    const txn = current.rows[0];
    const allowed = TRANSITIONS[txn.status] || [];

    if (!allowed.includes(newStatus)) {
      throw new Error(`Invalid transition from ${txn.status} to ${newStatus}`);
    }
    if (txn.status === 'EXCEPTION' && role !== 'supervisor') {
      throw new Error('Only a supervisor can resolve an exception');
    }

    const updates = { status: newStatus };
    const timestampFields = {
      VALIDATED: 'validated_at',
      AUTHORIZED: 'authorized_at',
      COMPLETED: 'completed_at',
      SETTLED: 'settled_at',
    };

    if (timestampFields[newStatus]) {
      updates[timestampFields[newStatus]] = new Date();
    }
    if (evidenceRef) {
      updates.evidence_ref = evidenceRef;
    }
    if (newStatus === 'COMPLETED' || newStatus === 'SETTLED') {
      updates.supervisor_id = userId;
    }

    const setClause = Object.keys(updates).map((k, i) => `${k} = $${i + 2}`).join(', ');
    const values = [transactionId, ...Object.values(updates)];

    const result = await client.query(
      `UPDATE transactions SET ${setClause}, updated_at = NOW() WHERE id = $1 RETURNING *`,
      values
    );

    await logAudit(client, 'transactions', transactionId, 'STATUS_CHANGE', txn, result.rows[0], userId);

    if (newStatus === 'VOIDED' && txn.fastag_wallet_id) {
      const refund = await client.query(
        'UPDATE fastag_wallets SET balance = balance + $2 WHERE id = $1 RETURNING *',
        [txn.fastag_wallet_id, txn.fee]
      );
      await logAudit(client, 'fastag_wallets', txn.fastag_wallet_id, 'REFUND', null, { ...refund.rows[0], amount: txn.fee, transaction_id: txn.id }, userId);
    }

    await client.query('COMMIT');
    return result.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function getTransactions(filters = {}) {
  let where = 'WHERE 1=1';
  const params = [];
  let paramIdx = 1;

  if (filters.laneId) {
    where += ` AND t.lane_id = $${paramIdx++}`;
    params.push(filters.laneId);
  }
  if (filters.status) {
    where += ` AND t.status = $${paramIdx++}`;
    params.push(filters.status);
  }
  if (filters.fromDate) {
    where += ` AND t.initiated_at >= $${paramIdx++}`;
    params.push(filters.fromDate);
  }
  if (filters.toDate) {
    where += ` AND t.initiated_at <= $${paramIdx++}`;
    params.push(filters.toDate);
  }

  params.push(filters.limit || 100, filters.offset || 0);

  const result = await query(
    `SELECT t.*, l.lane_number, u.username as operator_name
     FROM transactions t
     LEFT JOIN lanes l ON t.lane_id = l.id
     LEFT JOIN users u ON t.operator_id = u.id
     ${where}
     ORDER BY t.initiated_at DESC
     LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
    params
  );

  return result.rows;
}

// date: YYYY-MM-DD in the business timezone. VOIDED transactions are left out.
export async function getDailySummary(laneId, dateStr) {
  const result = await query(
    `SELECT
       COUNT(*) as total_transactions,
       COALESCE(SUM(fee), 0) as total_revenue,
       COUNT(*) FILTER (WHERE payment_mode = 'CASH') as cash_count,
       COALESCE(SUM(fee) FILTER (WHERE payment_mode = 'CASH'), 0) as cash_revenue,
       COUNT(*) FILTER (WHERE payment_mode = 'QR') as qr_count,
       COALESCE(SUM(fee) FILTER (WHERE payment_mode = 'QR'), 0) as qr_revenue,
       COUNT(*) FILTER (WHERE payment_mode = 'FASTAG') as fastag_count,
       COALESCE(SUM(fee) FILTER (WHERE payment_mode = 'FASTAG'), 0) as fastag_revenue,
       COUNT(*) FILTER (WHERE status = 'EXCEPTION') as exceptions
     FROM transactions
     WHERE lane_id = $1 AND DATE(initiated_at) = $2 AND status <> 'VOIDED'`,
    [laneId, dateStr]
  );

  return result.rows[0];
}