import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import apiRouter from './api.js';

process.env.ADMIN_ACCESS_CODE = 'test-admin-code';
process.env.GEMINI_API_KEY = 'test-gemini-key';
process.env.GROQ_API_KEY = 'test-groq-key';
process.env.NODE_ENV = 'test';

const originalFetch = globalThis.fetch;
let fakeResponse;
const requestHistory = [];
let server;
let baseUrl;
let adminCookie;

globalThis.fetch = async (url, options) => {
  requestHistory.push({ url, options });
  return fakeResponse(url, options);
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api', apiRouter);
  server = await new Promise((resolve) => {
    const listener = app.listen(0, () => resolve(listener));
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const login = await originalFetch(`${baseUrl}/api/admin/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: process.env.ADMIN_ACCESS_CODE })
  });
  assert.equal(login.status, 200);
  adminCookie = login.headers.getSetCookie()[0].split(';')[0];
});

after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
});

test('Gemini requests use the current model and keep the API key server-side', async () => {
  const data = {
    refHi: 'हवालہ',
    refUr: 'حوالہ',
    refEn: 'Reference',
    arabic: 'آية',
    transHi: 'अनुवाद',
    transUr: 'ترجمہ',
    transEn: 'Translation'
  };
  requestHistory.length = 0;
  fakeResponse = () => jsonResponse({
    candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }]
  });

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat' })
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.data, data);
  assert.equal(result.provider, 'gemini');
  assert.equal(result.model, 'gemini-3.5-flash-lite');
  assert.match(requestHistory[0].url, /models\/gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(requestHistory[0].options.headers['x-goog-api-key'], process.env.GEMINI_API_KEY);
});

test('translation generation returns Hindi, Urdu, and English values', async () => {
  const data = { hi: 'ईमानदारी', ur: 'ایمانداری', en: 'Honesty' };
  requestHistory.length = 0;
  fakeResponse = () => jsonResponse({
    candidates: [{ content: { parts: [{ text: JSON.stringify(data) }] } }]
  });

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({
      kind: 'translation',
      prompt: 'Translate "Honesty" into Hindi, Urdu, and English.'
    })
  });

  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, data);
  const schema = JSON.parse(requestHistory[0].options.body).generationConfig.responseSchema;
  assert.deepEqual(schema.required, ['hi', 'ur', 'en']);
});

test('selecting Groq uses Groq directly without trying Gemini', async () => {
  const data = {
    refHi: 'हवालہ',
    refUr: 'حوالہ',
    refEn: 'Reference',
    arabic: 'آية',
    transHi: 'अनुवाद',
    transUr: 'ترجمہ',
    transEn: 'Translation'
  };
  requestHistory.length = 0;
  fakeResponse = () => jsonResponse({
    choices: [{ message: { content: JSON.stringify(data) } }]
  });

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat', provider: 'groq' })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).provider, 'groq');
  assert.equal(requestHistory.length, 1);
  assert.match(requestHistory[0].url, /api\.groq\.com/);
});

test('Groq retries JSON validation failures in JSON object mode', async () => {
  const data = {
    refHi: 'हवालہ',
    refUr: 'حوالہ',
    refEn: 'Reference',
    arabic: 'آية',
    transHi: 'अनुवाद',
    transUr: 'ترجمہ',
    transEn: 'Translation'
  };
  requestHistory.length = 0;
  fakeResponse = () => requestHistory.length === 1
    ? jsonResponse({
        error: {
          message: "Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details."
        }
      }, 400)
    : jsonResponse({ choices: [{ message: { content: JSON.stringify(data) } }] });

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat', provider: 'groq' })
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, data);
  assert.equal(requestHistory.length, 2);
  assert.equal(JSON.parse(requestHistory[0].options.body).response_format.type, 'json_schema');
  assert.equal(JSON.parse(requestHistory[1].options.body).response_format.type, 'json_object');
});

test('selecting Gemini does not silently switch to Groq when Gemini fails', async () => {
  requestHistory.length = 0;
  fakeResponse = () => jsonResponse({
    error: { message: 'Model is experiencing high demand.' }
  }, 503);

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat', provider: 'gemini' })
  });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /Gemini generation failed/);
  assert.equal(requestHistory.length, 3);
  assert.ok(requestHistory.every(({ url }) => url.includes('generativelanguage.googleapis.com')));
});

test('Gemini provider errors are returned with useful diagnostics', async () => {
  requestHistory.length = 0;
  fakeResponse = () => jsonResponse({
    error: { message: 'Model is unavailable to this project.' }
  }, 404);

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat' })
  });
  assert.equal(response.status, 502);
  assert.match((await response.json()).error, /Model is unavailable to this project/);
  assert.equal(requestHistory.length, 4);
});

test('Gemini model failures automatically fall back to Groq with a strict JSON schema', async () => {
  const data = {
    refHi: 'हवालہ',
    refUr: 'حوالہ',
    refEn: 'Reference',
    arabic: 'آية',
    transHi: 'अनुवाद',
    transUr: 'ترجمہ',
    transEn: 'Translation'
  };
  requestHistory.length = 0;
  fakeResponse = (url) => url.includes('generativelanguage.googleapis.com')
    ? jsonResponse({ error: { message: 'Model is experiencing high demand.' } }, 503)
    : jsonResponse({ choices: [{ message: { content: JSON.stringify(data) } }] });

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat' })
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.data, data);
  assert.equal(result.provider, 'groq');
  assert.equal(result.model, 'openai/gpt-oss-20b');
  assert.equal(requestHistory.length, 4);

  const groqRequest = requestHistory[3];
  assert.match(groqRequest.url, /api\.groq\.com\/openai\/v1\/chat\/completions$/);
  assert.equal(groqRequest.options.headers.Authorization, 'Bearer test-groq-key');
  const schema = JSON.parse(groqRequest.options.body).response_format.json_schema.schema;
  assert.equal(schema.type, 'object');
  assert.equal(schema.properties.arabic.type, 'string');
  assert.equal(schema.additionalProperties, false);
});

test('an invalid Gemini key skips remaining Gemini models and falls back to Groq', async () => {
  const data = {
    refHi: 'हवालہ',
    refUr: 'حوالہ',
    refEn: 'Reference',
    arabic: 'آية',
    transHi: 'अनुवाद',
    transUr: 'ترجمہ',
    transEn: 'Translation'
  };
  requestHistory.length = 0;
  fakeResponse = (url) => url.includes('generativelanguage.googleapis.com')
    ? jsonResponse({ error: { message: 'API key not valid. Please pass a valid API key.' } }, 400)
    : jsonResponse({ choices: [{ message: { content: JSON.stringify(data) } }] });

  const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie
    },
    body: JSON.stringify({ kind: 'ayat', prompt: 'Generate an ayat' })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).provider, 'groq');
  assert.equal(requestHistory.length, 2);
});

test('Groq is used directly when no Gemini key is configured', async () => {
  const geminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  requestHistory.length = 0;
  fakeResponse = () => jsonResponse({
    choices: [{ message: { content: JSON.stringify({ catHi: 'श्रेणी', catUr: 'قسم', catEn: 'Category', titleHi: 'शीर्षक', titleUr: 'عنوان', titleEn: 'Title', detailHi: 'विवरण', detailUr: 'تفصیل', detailEn: 'Detail', takeawayHi: 'सीख', takeawayUr: 'سبق', takeawayEn: 'Takeaway' }) } }]
  });

  try {
    const response = await originalFetch(`${baseUrl}/api/ai/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie
      },
      body: JSON.stringify({ kind: 'topic', prompt: 'Generate a topic' })
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).provider, 'groq');
    assert.equal(requestHistory.length, 1);
    assert.match(requestHistory[0].url, /api\.groq\.com/);
  } finally {
    process.env.GEMINI_API_KEY = geminiKey;
  }
});

test('MongoDB bootstrap explains when the deployment URI is missing', async () => {
  const mongoUri = process.env.MONGODB_URI;
  delete process.env.MONGODB_URI;

  try {
    const response = await originalFetch(`${baseUrl}/api/state`);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /MONGODB_URI is missing from the server environment/);

    const health = await originalFetch(`${baseUrl}/api/health`);
    const status = await health.json();
    assert.equal(status.mongoConfigured, false);
    assert.equal(status.database, 'disconnected');
  } finally {
    if (mongoUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = mongoUri;
  }
});

test('community notes are not reported as saved when MongoDB is unavailable', async () => {
  const response = await originalFetch(`${baseUrl}/api/communitynotes`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ author: 'Visitor', text: 'A community note' })
  });

  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /MongoDB is not connected/);
});

test('contact messages are not reported as saved when MongoDB is unavailable', async () => {
  const response = await originalFetch(`${baseUrl}/api/contacts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Visitor', phone: '1234567890', message: 'A message' })
  });

  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /MongoDB is not connected/);
});
