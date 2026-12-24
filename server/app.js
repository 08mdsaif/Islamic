import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import apiRouter from './routes/api.js';

const app = express();
const currentDir = path.dirname(fileURLToPath(import.meta.url));
let databaseConnection;
mongoose.connection.on('disconnected', () => {
  databaseConnection = undefined;
});
const databaseIndependentRoutes = new Set([
  'GET /api/admin/session',
  'POST /api/admin/verify',
  'POST /api/admin/logout',
  'POST /api/ai/generate'
]);

export function connectToDatabase() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return Promise.resolve(false);
  if (mongoose.connection.readyState === 1) return Promise.resolve(true);
  if (mongoose.connection.readyState === 2) {
    return databaseConnection || mongoose.connection.asPromise().then(() => true);
  }

  if (!databaseConnection) {
    databaseConnection = mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 })
      .then(() => true)
      .catch((error) => {
        databaseConnection = undefined;
        throw error;
      });
  }
  return databaseConnection;
}

app.disable('x-powered-by');
const frontendOrigin = process.env.FRONTEND_URL
  ? new URL(process.env.FRONTEND_URL).origin
  : undefined;

app.use('/api', (req, res, next) => {
  const origin = req.get('Origin');
  let allowedOrigin;

  if (origin) {
    let requestOrigin;
    try {
      requestOrigin = new URL(origin);
    } catch {
      return res.status(403).json({ error: 'Request origin is not allowed.' });
    }

    const isConfiguredOrigin = requestOrigin.origin === frontendOrigin;
    const isSameHost = !frontendOrigin && requestOrigin.host === req.get('host');
    const isLocalDevelopmentOrigin = process.env.NODE_ENV !== 'production'
      && ['localhost', '127.0.0.1', '[::1]'].includes(requestOrigin.hostname);
    allowedOrigin = isConfiguredOrigin || isSameHost || isLocalDevelopmentOrigin;
    if (!allowedOrigin) {
      return res.status(403).json({ error: 'Request origin is not allowed.' });
    }

    if (frontendOrigin || isLocalDevelopmentOrigin) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin.origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.vary('Origin');
    }
  }

  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());
app.use(async (req, res, next) => {
  if (databaseIndependentRoutes.has(`${req.method} ${req.path}`)) return next();

  try {
    await connectToDatabase();
    next();
  } catch (error) {
    console.error('MongoDB connection failed:', error.message);
    res.status(503).json({
      error: 'MongoDB connection failed. Check MONGODB_URI, Atlas Network Access, and database credentials.'
    });
  }
});
app.use('/api', apiRouter);
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

if (process.env.NODE_ENV === 'production' && process.env.VERCEL !== '1') {
  const distDir = path.resolve(currentDir, '..', 'dist');
  app.use(express.static(distDir));
  app.get('*', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
}

app.use((err, _req, res, _next) => {
  console.error('Request failed:', err.message);
  if (res.headersSent) return;
  const status = err.status || 500;
  res.status(status).json({
    error: status >= 500 ? 'The server could not complete the request.' : err.message
  });
});

export default app;
