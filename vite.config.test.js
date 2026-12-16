import assert from 'node:assert/strict';
import test from 'node:test';
import viteConfig from './vite.config.js';

test('Vite development proxy uses the configured backend URL', () => {
  const previousBackendUrl = process.env.BACKEND_URL;
  process.env.BACKEND_URL = 'https://backend.example';

  try {
    const config = viteConfig({ mode: 'development' });
    assert.equal(config.server.proxy['/api'].target, 'https://backend.example');
  } finally {
    if (previousBackendUrl === undefined) delete process.env.BACKEND_URL;
    else process.env.BACKEND_URL = previousBackendUrl;
  }
});
