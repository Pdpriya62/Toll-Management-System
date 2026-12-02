import { query } from '../config/db.js';
import { calculateFee, processTransaction } from './fee.js';

const RETURN_DISCOUNT = 0.5; // return within 24 h costs half: 1.5x single for the round trip

// Active monthly pass for this plate at the lane's plaza and class.
async function findPass(vehicleNumber, laneId, vehicleClass) {
  const result = await query(
    `SELECT * FROM monthly_passes
     WHERE vehicle_number = $1 AND vehicle_class = $3 AND active
       AND plaza_id = (SELECT plaza_id FROM lanes WHERE id = $2)
       AND CURRENT_DATE BETWEEN valid_from AND valid_to
     LIMIT 1`,
    [vehicleNumber, laneId, vehicleClass]
  );
  return result.rows[0];
}

// Latest paid single trip in the last 24 h at this plaza that has not been returned yet.
async function findOutboundTrip(vehicleNumber, laneId, vehicleClass) {
  const result = await query(
    `SELECT t.id FROM transactions t
     WHERE t.vehicle_number = $1 AND t.vehicle_class = $3
       AND t.plaza_id = (SELECT plaza_id FROM lanes WHERE id = $2)
       AND t.initiated_at > NOW() - INTERVAL '24 hours'
       AND t.status NOT IN ('VOIDED', 'EXCEPTION') AND t.fee > 0 AND t.return_of_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM transactions r WHERE r.return_of_id = t.id)
     ORDER BY t.initiated_at DESC LIMIT 1`,
    [vehicleNumber, laneId, vehicleClass]
  );
  return result.rows[0];
}

export async function lookupVehicle(vehicleNumber) {
  const [blacklist, exempt] = await Promise.all([
    query('SELECT * FROM blacklist WHERE vehicle_number = $1 AND active = true', [vehicleNumber]),
    query('SELECT * FROM exempt_vehicles WHERE vehicle_number = $1 AND active = true', [vehicleNumber]),
  ]);
  return { blacklist: blacklist.rows[0], exempt: exempt.rows[0] };
}

/**
 * Applies the lane rules to a validated event and records the transaction.
 * Returns { status, body } for business outcomes; throws on unexpected errors (including DB down).
 * eventId makes replays idempotent; initiatedAt keeps the original time of a queued event.
 */
export async function recordLaneEvent(input, operatorId, { eventId = null, initiatedAt = null } = {}) {
  const { laneId, vehicleClass, vehicleNumber, evidenceRef } = input;

  if (eventId) {
    const existing = await query('SELECT * FROM transactions WHERE event_id = $1', [eventId]);
    if (existing.rows[0]) return { status: 200, body: existing.rows[0], duplicate: true };
  }

  const lane = (await query('SELECT status FROM lanes WHERE id = $1', [laneId])).rows[0];
  if (!lane) return { status: 404, body: { error: 'Lane not found' } };
  if (lane.status !== 'OPEN') return { status: 409, body: { error: 'Lane is closed' } };

  let paymentMode = input.paymentMode || 'CASH';
  let fee;
  try {
    fee = await calculateFee(laneId, vehicleClass);
  } catch (err) {
    if (err.message?.startsWith('No rate card')) return { status: 400, body: { error: err.message } };
    throw err;
  }
  let status = 'INITIATED';
  let exceptionReason = null;
  let returnOfId = null;

  // Precedence: exempt list, monthly pass, return journey, normal fare.
  // A blacklisted vehicle is recorded straight into EXCEPTION for a supervisor to resolve.
  const { blacklist, exempt } = vehicleNumber ? await lookupVehicle(vehicleNumber) : {};
  if (exempt) {
    paymentMode = 'EXEMPT';
    fee = 0;
  } else if (paymentMode === 'EXEMPT') {
    return { status: 400, body: { error: 'Only vehicles on the exempt list can pass as EXEMPT' } };
  } else if (vehicleNumber && await findPass(vehicleNumber, laneId, vehicleClass)) {
    paymentMode = 'PASS';
    fee = 0;
  } else if (paymentMode === 'PASS') {
    return { status: 400, body: { error: 'No active monthly pass for this vehicle, class and plaza' } };
  } else if (vehicleNumber && !blacklist) {
    const outbound = await findOutboundTrip(vehicleNumber, laneId, vehicleClass);
    if (outbound) {
      returnOfId = outbound.id;
      fee = Math.round(fee * RETURN_DISCOUNT * 100) / 100;
    }
  }
  if (paymentMode === 'FASTAG' && !vehicleNumber) {
    return { status: 400, body: { error: 'FASTag payment needs the vehicle number' } };
  }
  if (blacklist) {
    status = 'EXCEPTION';
    exceptionReason = `Blacklisted: ${blacklist.reason || 'no reason given'}`;
  }

  try {
    const transaction = await processTransaction({
      laneId, vehicleClass, vehicleNumber, fee, paymentMode, evidenceRef, operatorId,
      status, exceptionReason, returnOfId, eventId, initiatedAt,
    });
    return { status: 201, body: transaction };
  } catch (err) {
    if (err.code === 'FASTAG_DECLINED') return { status: 400, body: { error: err.message } };
    throw err;
  }
}
