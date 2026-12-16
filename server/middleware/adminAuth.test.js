import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasAdminSession,
  issueAdminSession,
  requireAdminSession,
  verifyAccessCode
} from './adminAuth.js';

test('admin access code is read from the server environment', () => {
  const previous = process.env.ADMIN_ACCESS_CODE;
  process.env.ADMIN_ACCESS_CODE = 'test-secret';
  try {
    assert.equal(verifyAccessCode('test-secret'), true);
    assert.equal(verifyAccessCode('wrong-secret'), false);
    assert.equal(verifyAccessCode(undefined), false);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_ACCESS_CODE;
    else process.env.ADMIN_ACCESS_CODE = previous;
  }
});

test('admin session cookie is signed and validated', () => {
  let token;
  issueAdminSession({
    cookie(name, value, options) {
      assert.equal(name, 'ip_admin_session');
      assert.equal(options.httpOnly, true);
      token = value;
    }
  });

  assert.equal(hasAdminSession({ cookies: { ip_admin_session: token } }), true);
  assert.equal(hasAdminSession({ cookies: { ip_admin_session: `${token}tampered` } }), false);
});

test('admin cookie supports configured cross-origin production deployments', () => {
  const previous = {
    frontendUrl: process.env.FRONTEND_URL,
    backendUrl: process.env.BACKEND_URL,
    nodeEnv: process.env.NODE_ENV
  };
  process.env.FRONTEND_URL = 'https://frontend.example';
  process.env.BACKEND_URL = 'https://backend.example';
  process.env.NODE_ENV = 'production';

  try {
    let options;
    issueAdminSession({
      cookie(_name, _value, cookieOptions) {
        options = cookieOptions;
      }
    });
    assert.equal(options.sameSite, 'none');
    assert.equal(options.secure, true);
  } finally {
    if (previous.frontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = previous.frontendUrl;
    if (previous.backendUrl === undefined) delete process.env.BACKEND_URL;
    else process.env.BACKEND_URL = previous.backendUrl;
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
  }
});

test('protected routes reject requests without a valid admin session', () => {
  let statusCode;
  let payload;
  requireAdminSession(
    { cookies: {} },
    {
      status(code) {
        statusCode = code;
        return this;
      },
      json(value) {
        payload = value;
      }
    },
    () => assert.fail('Unauthenticated request must not continue.')
  );
  assert.equal(statusCode, 401);
  assert.equal(payload.error, 'Admin sign-in is required.');
});
