import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cookieParser from 'cookie-parser';
import express from 'express';
import mongoose from 'mongoose';
import apiRouter from './routes/api.js';

const app = express();
const port = Number(process.env.PORT) || 3001;
const currentDir = path.dirname(fileURLToPath(import.meta.url));

app.disable('x-powered-by');
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());
app.use('/api', apiRouter);
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

if (process.env.NODE_ENV === 'production') {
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

async function start() {
  if (process.env.MONGODB_URI) {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('Connected to MongoDB.');
  } else {
    console.warn('MONGODB_URI is not set; app data will be stored in browser localStorage only.');
  }

  app.listen(port, () => {
    console.log(`Islamic Portal API listening on http://localhost:${port}`);
  });
}

start().catch((error) => {
  console.error('Server startup failed:', error.message);
  process.exitCode = 1;
});
