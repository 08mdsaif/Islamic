import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { afterEach, test } from 'node:test';
import { isApiAlreadyRunning } from './devServer.js';

const servers = [];

async function listen(handler) {
  const server = createServer(handler);
  servers.push(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) =>
    new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    })
  ));
});

test('recognizes and reuses a healthy existing API', async () => {
  const port = await listen((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ status: 'ok' }));
  });

  assert.equal(await isApiAlreadyRunning(port), true);
});

test('does not treat a closed port as an existing API', async () => {
  const port = await listen((_req, res) => res.end());
  await new Promise((resolve, reject) => {
    servers.pop().close((error) => error ? reject(error) : resolve());
  });

  assert.equal(await isApiAlreadyRunning(port), false);
});

test('does not reuse a service without the app health response', async () => {
  const port = await listen((_req, res) => {
    res.statusCode = 404;
    res.end();
  });

  assert.equal(await isApiAlreadyRunning(port), false);
});
