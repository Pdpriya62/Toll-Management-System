import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { io } from 'socket.io-client';

const API_BASE = process.env.API_BASE || 'http://localhost:3001';
const LANE_ID = parseInt(process.env.LANE_ID) || 1;
const OPERATOR_USER = process.env.OPERATOR_USER || 'operator';
const OPERATOR_PASS = process.env.OPERATOR_PASS || 'op123';
// Camera stand-in: set PLATE_IMAGES to a folder of plate photos (e.g. ../datasets/synthetic)
// and each vehicle's plate comes from the OCR service instead of a random string.
const PLATE_IMAGES = process.env.PLATE_IMAGES;
const OCR_BASE = process.env.OCR_BASE || 'http://localhost:8001';

const vehicleClasses = ['CAR', 'LCV', 'TRUCK', 'BUS', 'TWO_WHEELER'];
const paymentModes = ['CASH', 'QR', 'FASTAG'];

let authToken = null;
let socket = null;

const pick = (items) => items[Math.floor(Math.random() * items.length)];

// Indian format: state, 2-digit district, series letters, 4-digit number (e.g. MH12AB1234).
function randomPlate() {
  const states = ['MH', 'DL', 'KA', 'TN', 'GJ', 'UP', 'RJ', 'WB'];
  const district = String(1 + Math.floor(Math.random() * 99)).padStart(2, '0');
  const series = pick('ABCDEFGHJKLMNPRSTUVWXYZ') + pick('ABCDEFGHJKLMNPRSTUVWXYZ');
  const number = String(1 + Math.floor(Math.random() * 9999)).padStart(4, '0');
  return `${pick(states)}${district}${series}${number}`;
}

let plateFiles;
async function plateFromCamera() {
  plateFiles ??= (await readdir(PLATE_IMAGES)).filter((f) => /\.(jpe?g|png)$/i.test(f));
  if (!plateFiles.length) throw new Error(`No images in ${PLATE_IMAGES}`);
  const file = pick(plateFiles);
  const body = new FormData();
  body.append('file', new Blob([await readFile(join(PLATE_IMAGES, file))], { type: 'image/jpeg' }), file);
  const res = await fetch(`${OCR_BASE}/ocr`, { method: 'POST', body });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'OCR failed');
  console.log(`📷 ${file}: OCR read ${data.plate_number}${data.matched ? '' : ' (unsure)'}`);
  return { vehicleNumber: data.matched ? data.plate_number : undefined, evidenceRef: data.evidence_ref };
}

async function login() {
  const res = await fetch(`${API_BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: OPERATOR_USER, password: OPERATOR_PASS }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Login failed');
  authToken = data.token;
  console.log('Logged in as', OPERATOR_USER);
  return data.token;
}

async function sendLaneEvent(vehicleClass, vehicleNumber, paymentMode, evidenceRef) {
  const res = await fetch(`${API_BASE}/api/lanes/event`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`,
    },
    body: JSON.stringify({
      laneId: LANE_ID,
      vehicleClass,
      vehicleNumber,
      paymentMode,
      evidenceRef,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Event failed');
  return data;
}

async function transitionTransaction(transactionId, status) {
  const res = await fetch(`${API_BASE}/api/transactions/${transactionId}/transition`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${authToken}`,
    },
    body: JSON.stringify({ status }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Transition failed');
  return data;
}

function connectSocket() {
  socket = io(API_BASE, { transports: ['websocket', 'polling'], auth: { token: authToken } });

  socket.on('connect', () => {
    console.log('Socket connected:', socket.id);
    socket.emit('join_lane', LANE_ID);
  });

  socket.on('transaction_created', (txn) => {
    console.log('\n📍 NEW TRANSACTION:', txn.id, txn.vehicle_class, txn.vehicle_number, '₹' + txn.fee, txn.payment_mode);
  });

  socket.on('transaction_updated', (txn) => {
    console.log('🔄 TRANSITION:', txn.id, '→', txn.status);
  });

  socket.on('disconnect', () => {
    console.log('Socket disconnected');
  });

  socket.on('connect_error', (err) => {
    console.error('Socket error:', err.message);
  });
}

// Lane devices report health every 10 s; the camera sometimes reports low light.
const DEVICES = [['CAMERA', 'cam'], ['RFID', 'rfid'], ['BARRIER', 'barrier']];
async function sendHeartbeats() {
  for (const [type, name] of DEVICES) {
    const degraded = type === 'CAMERA' && Math.random() < 0.1;
    try {
      const res = await fetch(`${API_BASE}/api/devices/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          deviceId: `lane${LANE_ID}-${name}`,
          type,
          laneId: LANE_ID,
          status: degraded ? 'DEGRADED' : 'OK',
          detail: degraded ? 'Low light' : undefined,
        }),
      });
      if (!res.ok) console.error('Heartbeat failed:', (await res.json()).error);
    } catch (err) {
      console.error('Heartbeat error:', err.message);
    }
  }
}

async function simulateVehicle() {
  const vehicleClass = pick(vehicleClasses);
  const paymentMode = pick(paymentModes);

  try {
    const { vehicleNumber, evidenceRef } = PLATE_IMAGES
      ? await plateFromCamera()
      : { vehicleNumber: randomPlate(), evidenceRef: `IMG_${Date.now()}` };
    console.log(`\n🚗 Vehicle detected: ${vehicleNumber || 'unread plate'} (${vehicleClass}) - ${paymentMode}`);

    let txn;
    try {
      txn = await sendLaneEvent(vehicleClass, vehicleNumber, paymentMode, evidenceRef);
    } catch (err) {
      if (!err.message.startsWith('FASTag declined')) throw err;
      console.log('💳', err.message, '-> paying CASH');
      txn = await sendLaneEvent(vehicleClass, vehicleNumber, 'CASH', evidenceRef);
    }
    console.log('✅ Transaction created:', txn.id, 'Status:', txn.status);
    if (txn.status === 'EXCEPTION') {
      console.log('⛔', txn.exception_reason, '- barrier stays closed, waiting for supervisor');
      return;
    }

    // Auto-transition through states
    setTimeout(async () => {
      try {
        await transitionTransaction(txn.id, 'VALIDATED');
      } catch (e) { console.error('Validate error:', e.message); }
    }, 500);

    setTimeout(async () => {
      try {
        await transitionTransaction(txn.id, 'AUTHORIZED');
      } catch (e) { console.error('Authorize error:', e.message); }
    }, 1000);

    setTimeout(async () => {
      try {
        await transitionTransaction(txn.id, 'COMPLETED');
      } catch (e) { console.error('Complete error:', e.message); }
    }, 1500);

    setTimeout(async () => {
      try {
        await transitionTransaction(txn.id, 'SETTLED');
      } catch (e) { console.error('Settle error:', e.message); }
    }, 2000);

  } catch (err) {
    console.error('❌ Event error:', err.message);
  }
}

async function run() {
  console.log('=== TollEase Device Simulator ===');
  console.log('API:', API_BASE);
  console.log('Lane:', LANE_ID);
  console.log('Operator:', OPERATOR_USER);

  try {
    await login();
    connectSocket();
    await sendHeartbeats();
    setInterval(sendHeartbeats, 10000);

    console.log('\nStarting simulation... Press Ctrl+C to stop\n');

    // Initial burst
    for (let i = 0; i < 3; i++) {
      await simulateVehicle();
      await new Promise(r => setTimeout(r, 800));
    }

    // Continuous simulation
    setInterval(async () => {
      await simulateVehicle();
    }, 5000 + Math.random() * 5000);

  } catch (err) {
    console.error('Fatal error:', err.message);
    process.exit(1);
  }
}

run();