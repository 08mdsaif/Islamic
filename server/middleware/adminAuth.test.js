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
