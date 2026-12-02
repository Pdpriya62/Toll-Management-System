import 'dotenv/config';
import jwt from 'jsonwebtoken';
import { query } from '../config/db.js';
import { isConnectionError } from '../services/dbErrors.js';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET is not set (copy .env.example to .env)');

export function generateToken(user) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role }, JWT_SECRET, { expiresIn: '8h' });
}

export function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

export async function authMiddleware(req, res, next) {
  try {
    const auth = req.headers.authorization;
    if (!auth?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing or invalid authorization header' });
    }

    const token = auth.substring(7);
    const decoded = verifyToken(token);

    let user;
    try {
      user = (await query('SELECT id, username, role, full_name FROM users WHERE id = $1', [decoded.id])).rows[0];
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      // Database down: trust the signed token so lanes keep working (offline queue).
      // Trade-off: a user deleted meanwhile keeps access until the token expires (8 h).
      user = { id: decoded.id, username: decoded.username, role: decoded.role, offline: true };
    }
    if (!user) return res.status(401).json({ error: 'User not found' });

    req.user = user;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Token expired' });
    if (err.name === 'JsonWebTokenError') return res.status(401).json({ error: 'Invalid token' });
    console.error('Auth error:', err);
    res.status(500).json({ error: 'Authentication failed' });
  }
}

export function roleMiddleware(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}