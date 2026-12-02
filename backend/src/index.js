import express from 'express';
import { createServer } from 'http';
import cors from 'cors';
import dotenv from 'dotenv';

import authRoutes from './routes/auth.js';
import laneRoutes from './routes/lanes.js';
import transactionRoutes from './routes/transactions.js';
import shiftRoutes from './routes/shifts.js';
import plazaRoutes from './routes/plazas.js';
import deviceRoutes from './routes/devices.js';
import fastagRoutes from './routes/fastag.js';
import passRoutes from './routes/passes.js';
import rateRoutes from './routes/rates.js';
import reportRoutes from './routes/reports.js';
import vehicleRoutes from './routes/vehicles.js';
import { initSchema, seedData } from './models/schema.js';
import { initSocket } from './sockets/lane.js';
import { startReplayLoop } from './services/offlineQueue.js';

dotenv.config();

const app = express();
const server = createServer(app);

const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173').split(',');
app.use(cors({ origin: corsOrigins }));
app.use(express.json());

app.use('/api/auth', authRoutes);
app.use('/api/lanes', laneRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/shifts', shiftRoutes);
app.use('/api/plazas', plazaRoutes);
app.use('/api/devices', deviceRoutes);
app.use('/api/fastag', fastagRoutes);
app.use('/api/passes', passRoutes);
app.use('/api/rates', rateRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/vehicles', vehicleRoutes);

app.get('/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

initSocket(server, corsOrigins);

const PORT = process.env.PORT || 3001;

async function start() {
  try {
    await initSchema();
    await seedData();

    startReplayLoop();
    server.listen(PORT, () => {
      console.log(`Backend running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();