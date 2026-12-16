import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import AppState from '../models/AppState.js';
import {
  clearAdminSession,
  hasAdminSession,
  issueAdminSession,
  requireAdminSession,
  verifyAccessCode
} from '../middleware/adminAuth.js';

const router = Router();
const maxStateBytes = 4.5 * 1024 * 1024;
const geminiModels = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash'
];
const groqModel = 'openai/gpt-oss-20b';
const aiSystemPrompt = 'You are an authentic, respectful Islamic scholar and educator. Provide accurate Quranic Arabic verses with diacritics (Tashkeel), authentic Sahih Hadith references, and clear translations in Hindi, Urdu, and English. Return strictly valid JSON matching the requested schema.';
const sharedStateKeys = new Set([
  'ip_topics_pool',
  'ip_active_topic_idx',
  'ip_daily_ayat',
  'ip_daily_hadith',
  'ip_ai_last_date',
  'ip_festivals',
  'ip_excel_cols_v2',
  'ip_excel_rows_v2',
  'ip_imp_cols_v2',
  'ip_imp_rows_v2',
  'ip_library_items_v2'
]);
const aiSchemas = {
  ayat: {
    type: 'OBJECT',
    properties: {
      refHi: { type: 'STRING' },
      refUr: { type: 'STRING' },
      refEn: { type: 'STRING' },
      arabic: { type: 'STRING' },
      transHi: { type: 'STRING' },
      transUr: { type: 'STRING' },
      transEn: { type: 'STRING' }
    },
    required: ['refHi', 'refUr', 'refEn', 'arabic', 'transHi', 'transUr', 'transEn']
  },
  hadith: {
    type: 'OBJECT',
    properties: {
      refHi: { type: 'STRING' },
      refUr: { type: 'STRING' },
      refEn: { type: 'STRING' },
      arabic: { type: 'STRING' },
      transHi: { type: 'STRING' },
      transUr: { type: 'STRING' },
      transEn: { type: 'STRING' }
    },
    required: ['refHi', 'refUr', 'refEn', 'arabic', 'transHi', 'transUr', 'transEn']
  },
  topic: {
    type: 'OBJECT',
    properties: {
      catHi: { type: 'STRING' },
      catUr: { type: 'STRING' },
      catEn: { type: 'STRING' },
      titleHi: { type: 'STRING' },
      titleUr: { type: 'STRING' },
      titleEn: { type: 'STRING' },
      detailHi: { type: 'STRING' },
      detailUr: { type: 'STRING' },
      detailEn: { type: 'STRING' },
      takeawayHi: { type: 'STRING' },
      takeawayUr: { type: 'STRING' },
      takeawayEn: { type: 'STRING' }
    },
    required: [
      'catHi', 'catUr', 'catEn', 'titleHi', 'titleUr', 'titleEn',
      'detailHi', 'detailUr', 'detailEn', 'takeawayHi', 'takeawayUr', 'takeawayEn'
    ]
  }
};

const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Try again later.' }
});

async function getProviderError(response) {
  const body = await response.text();
  if (!body) return `HTTP ${response.status}`;
  try {
    const parsed = JSON.parse(body);
    return parsed?.error?.message || `HTTP ${response.status}`;
  } catch {
    return body.slice(0, 240);
  }
}

function parseStructuredResult(kind, text, provider, model) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${provider} (${model}) returned invalid JSON.`);
  }
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    aiSchemas[kind].required.some((key) => typeof data[key] !== 'string')
  ) {
    throw new Error(`${provider} (${model}) returned data that does not match the requested format.`);
  }
  return data;
}

async function generateWithGemini(kind, prompt, model) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': process.env.GEMINI_API_KEY
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        systemInstruction: { parts: [{ text: aiSystemPrompt }] },
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: aiSchemas[kind]
        }
      }),
      signal: AbortSignal.timeout(20000)
    }
  );
  if (!response.ok) {
    const error = new Error(await getProviderError(response));
    error.status = response.status;
    throw error;
  }

  const result = await response.json();
  const text = result?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== 'string') {
    throw new Error(`Gemini (${model}) returned an empty response.`);
  }
  return parseStructuredResult(kind, text, 'Gemini', model);
}

function toGroqSchema(schema) {
  return {
    type: 'object',
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([key, value]) => [
        key,
        { type: value.type.toLowerCase() }
      ])
    ),
    required: schema.required,
    additionalProperties: false
  };
}

function isGroqOutputValidationError(error) {
  return (
    (error.status === 400 && /failed to validate json/i.test(error.message)) ||
    /Groq .* returned (invalid JSON|data that does not match|an empty response)/i.test(error.message)
  );
}

async function generateWithGroq(kind, prompt) {
  const requiredKeys = aiSchemas[kind].required.join(', ');
  for (let attempt = 0; attempt < 2; attempt++) {
    const retrying = attempt === 1;
    try {
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`
        },
        body: JSON.stringify({
          model: groqModel,
          messages: [
            {
              role: 'system',
              content: retrying
                ? `${aiSystemPrompt} Return only one JSON object with these string fields: ${requiredKeys}. Do not include markdown or extra text.`
                : aiSystemPrompt
            },
            { role: 'user', content: prompt }
          ],
          response_format: retrying
            ? { type: 'json_object' }
            : {
                type: 'json_schema',
                json_schema: {
                  name: `islamic_${kind}`,
                  strict: true,
                  schema: toGroqSchema(aiSchemas[kind])
                }
              }
        }),
        signal: AbortSignal.timeout(20000)
      });
      if (!response.ok) {
        const error = new Error(await getProviderError(response));
        error.status = response.status;
        throw error;
      }

      const result = await response.json();
      const text = result?.choices?.[0]?.message?.content;
      if (typeof text !== 'string') {
        throw new Error('Groq returned an empty response.');
      }
      return parseStructuredResult(kind, text, 'Groq', groqModel);
    } catch (error) {
      if (attempt === 0 && isGroqOutputValidationError(error)) continue;
      throw error;
    }
  }
  throw new Error('Groq output could not be validated after retrying.');
}

function isGeminiCredentialError(error) {
  return [400, 401, 403].includes(error.status) &&
    /api.?key|credential|auth|permission|not authorized|access denied/i.test(error.message);
}

router.get('/health', (_req, res) => {
  const aiProviders = {
    gemini: Boolean(process.env.GEMINI_API_KEY),
    groq: Boolean(process.env.GROQ_API_KEY)
  };
  res.json({
    status: 'ok',
    database: AppState.db.readyState === 1 ? 'connected' : 'local',
    aiConfigured: aiProviders.gemini || aiProviders.groq,
    aiProviders,
    adminConfigured: Boolean(process.env.ADMIN_ACCESS_CODE)
  });
});

router.get('/admin/session', (req, res) => {
  res.json({ authenticated: hasAdminSession(req) });
});

router.post('/admin/verify', adminLoginLimiter, (req, res) => {
  if (!process.env.ADMIN_ACCESS_CODE) {
    return res.status(503).json({ error: 'Admin access is not configured on the server.' });
  }
  if (!verifyAccessCode(req.body?.code)) {
    return res.status(401).json({ error: 'Invalid security code.' });
  }
  issueAdminSession(res);
  res.json({ authenticated: true });
});

router.post('/admin/logout', (_req, res) => {
  clearAdminSession(res);
  res.json({ authenticated: false });
});

router.get('/state', async (_req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.json({ persistence: 'local', data: {} });
  }
  try {
    const state = await AppState.findById('global').lean();
    const data = Object.fromEntries(
      Object.entries(state?.data || {}).filter(([key]) => sharedStateKeys.has(key))
    );
    res.json({ persistence: 'mongodb', data });
  } catch (error) {
    next(error);
  }
});

router.put('/state', requireAdminSession, async (req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected; changes remain in this browser.' });
  }

  const { data } = req.body || {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return res.status(400).json({ error: 'State must be a key/value object.' });
  }

  const entries = Object.entries(data);
  if (entries.length > sharedStateKeys.size || entries.some(([key, value]) =>
    !sharedStateKeys.has(key) || typeof value !== 'string'
  )) {
    return res.status(400).json({ error: 'State contains unsupported values.' });
  }
  if (Buffer.byteLength(JSON.stringify(data), 'utf8') > maxStateBytes) {
    return res.status(413).json({ error: 'App state exceeds the 4.5 MB storage limit.' });
  }

  try {
    await AppState.findByIdAndUpdate(
      'global',
      { $set: { data } },
      { upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );
    res.json({ persistence: 'mongodb', saved: true });
  } catch (error) {
    next(error);
  }
});

router.post('/ai/generate', requireAdminSession, async (req, res, next) => {
  const { kind, prompt, provider = 'auto' } = req.body || {};
  if (!Object.hasOwn(aiSchemas, kind) || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000) {
    return res.status(400).json({ error: 'A supported generation kind and prompt (up to 4,000 characters) are required.' });
  }
  if (!['auto', 'gemini', 'groq'].includes(provider)) {
    return res.status(400).json({ error: 'Provider must be auto, gemini, or groq.' });
  }
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY);
  const groqConfigured = Boolean(process.env.GROQ_API_KEY);
  if (provider === 'gemini' && !geminiConfigured) {
    return res.status(503).json({ error: 'Gemini is not configured on the server.' });
  }
  if (provider === 'groq' && !groqConfigured) {
    return res.status(503).json({ error: 'Groq is not configured on the server.' });
  }
  if (provider === 'auto' && !geminiConfigured && !groqConfigured) {
    return res.status(503).json({ error: 'Set GEMINI_API_KEY and/or GROQ_API_KEY in the server .env file.' });
  }

  const failures = [];
  if (provider !== 'groq' && geminiConfigured) {
    for (const model of geminiModels) {
      try {
        const data = await generateWithGemini(kind, prompt, model);
        return res.json({ data, provider: 'gemini', model });
      } catch (error) {
        failures.push(`Gemini ${model}: ${error.message}`);
        if (isGeminiCredentialError(error)) break;
      }
    }
  }

  if (provider !== 'gemini' && groqConfigured) {
    try {
      const data = await generateWithGroq(kind, prompt);
      return res.json({ data, provider: 'groq', model: groqModel });
    } catch (error) {
      failures.push(`Groq ${groqModel}: ${error.message}`);
    }
  }

  console.error(`${provider} AI generation failed:`, failures.join(' | '));
  res.status(502).json({
    error: `${provider === 'auto' ? 'All configured AI providers failed.' : `${provider === 'gemini' ? 'Gemini' : 'Groq'} generation failed.`} ${failures.join(' | ')}`
  });
});

export default router;
