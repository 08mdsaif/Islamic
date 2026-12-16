import app, { connectToDatabase } from './app.js';
import { isApiAlreadyRunning } from './devServer.js';

const port = Number(process.env.PORT) || 3001;

async function start() {
  if (await isApiAlreadyRunning(port)) {
    console.log(`API is already healthy on port ${port}; reusing it.`);
    return;
  }

  if (process.env.MONGODB_URI) {
    await connectToDatabase();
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
