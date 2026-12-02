// Offline mode: when Postgres is unreachable, lane events are appended to a local JSONL file
// and replayed in order once the database is back. Each event carries an event_id, so a replay
// that crashes half way can run again without double-charging.
import { appendFile, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { recordLaneEvent } from './laneEvent.js';
import { emitLaneEvent } from '../sockets/lane.js';
import { isConnectionError } from './dbErrors.js';

const QUEUE = process.env.OFFLINE_QUEUE_FILE || fileURLToPath(new URL('../../offline-queue.jsonl', import.meta.url));
const PROCESSING = `${QUEUE}.processing`;
const FAILED = `${QUEUE}.failed`;

export { isConnectionError };

export async function enqueue(input, operatorId) {
  const entry = { eventId: randomUUID(), receivedAt: new Date().toISOString(), operatorId, input };
  await appendFile(QUEUE, JSON.stringify(entry) + '\n');
  return entry;
}

async function readLines(file) {
  if (!existsSync(file)) return [];
  return (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

let running = false;

/** Replays queued events. Stops at the first connection error and keeps the rest for next time. */
export async function replayQueue() {
  if (running) return { replayed: 0, failed: 0, pending: true };
  running = true;
  let replayed = 0, failed = 0;
  try {
    // Take the current queue atomically; new events go to a fresh file meanwhile.
    if (!existsSync(PROCESSING) && existsSync(QUEUE)) await rename(QUEUE, PROCESSING);
    const entries = await readLines(PROCESSING);
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      try {
        const result = await recordLaneEvent(e.input, e.operatorId, { eventId: e.eventId, initiatedAt: e.receivedAt });
        if (result.status === 201) {
          emitLaneEvent(e.input.laneId, 'transaction_created', result.body);
          replayed++;
        } else if (!result.duplicate) {
          // Business rule said no (closed lane, no rate...): keep it for a supervisor to look at.
          await appendFile(FAILED, JSON.stringify({ ...e, error: result.body.error }) + '\n');
          failed++;
        }
      } catch (err) {
        if (!isConnectionError(err)) throw err;
        await writeFile(PROCESSING, entries.slice(i).map((x) => JSON.stringify(x) + '\n').join(''));
        return { replayed, failed, pending: true };
      }
    }
    if (existsSync(PROCESSING)) await unlink(PROCESSING);
    if (replayed || failed) console.log(`Offline queue: replayed ${replayed}, failed ${failed}`);
    return { replayed, failed, pending: false };
  } finally {
    running = false;
  }
}

export async function queueSize() {
  return (await readLines(QUEUE)).length + (await readLines(PROCESSING)).length;
}

export function startReplayLoop(intervalMs = 5000) {
  const timer = setInterval(() => replayQueue().catch((err) => console.error('Offline replay error:', err)), intervalMs);
  timer.unref();
  return timer;
}
