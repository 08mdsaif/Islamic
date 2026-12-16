import assert from 'node:assert/strict';
import { after, test } from 'node:test';

process.env.FRONTEND_URL = 'https://frontend.example';
process.env.NODE_ENV = 'development';

const { default: app } = await import('./app.js');
const server = app.listen(0);
const address = await new Promise((resolve) => server.once('listening', () => resolve(server.address())));
const baseUrl = `http://127.0.0.1:${address.port}`;

after(() => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

test('allows credentialed preflight requests from the configured frontend', async () => {
  const response = await fetch(`${baseUrl}/api/state`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://frontend.example',
      'Access-Control-Request-Method': 'PUT',
      'Access-Control-Request-Headers': 'content-type'
    }
  });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), 'https://frontend.example');
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
});

test('allows Vite fallback ports during local development', async () => {
  const response = await fetch(`${baseUrl}/api/state`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://localhost:5174' }
  });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), 'http://localhost:5174');
});

test('rejects requests from an unconfigured frontend', async () => {
  const response = await fetch(`${baseUrl}/api/state`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://untrusted.example' }
  });

  assert.equal(response.status, 403);
});
