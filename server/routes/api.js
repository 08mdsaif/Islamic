import { randomUUID } from 'node:crypto';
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
import {
  canWriteAppState,
  readAppState,
  stateKeys,
  writeAppState
} from '../stateStore.js';

const router = Router();
const maxStateBytes = 4.5 * 1024 * 1024;
const publicSubmissionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many submissions. Try again later.' }
});
const geminiModels = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash'
];
const groqModel = 'openai/gpt-oss-20b';
const aiSystemPrompt = 'You are an authentic, respectful Islamic scholar and educator. Provide accurate Quranic Arabic verses with diacritics (Tashkeel), authentic Sahih Hadith references, and clear translations in Hindi, Urdu, and English. Return strictly valid JSON matching the requested schema.';
const mongoUnavailableMessage = () => process.env.MONGODB_URI
  ? 'MongoDB is configured but not connected. Check Atlas Network Access, database credentials, and deployment logs.'
  : 'MONGODB_URI is missing from the server environment. Add it to the deployment environment variables and redeploy.';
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
  },
  translation: {
    type: 'OBJECT',
    properties: {
      hi: { type: 'STRING' },
      ur: { type: 'STRING' },
      en: { type: 'STRING' }
    },
    required: ['hi', 'ur', 'en']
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
    database: AppState.db.readyState === 1 ? 'connected' : 'disconnected',
    mongoConfigured: Boolean(process.env.MONGODB_URI),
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
    return res.status(503).json({ error: mongoUnavailableMessage() });
  }
  try {
    const legacyData = AppState.findById('global')
      .lean()
      .then((state) => state?.data || {});
    const { data, migratedKeys } = await readAppState(
      AppState.db,
      legacyData,
      hasAdminSession(_req)
    );
    res.json({ persistence: 'mongodb', data, migratedKeys });
  } catch (error) {
    next(error);
  }
});

router.put('/state', async (req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected; changes were not saved.' });
  }

  const { data } = req.body || {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return res.status(400).json({ error: 'State must be a key/value object.' });
  }

  const entries = Object.entries(data);
  if (entries.length === 0) {
    return res.status(400).json({ error: 'At least one state value is required.' });
  }
  if (entries.some(([key, value]) =>
    !stateKeys.has(key) || typeof value !== 'string'
  )) {
    return res.status(400).json({ error: 'State contains unsupported values.' });
  }
  if (!canWriteAppState(entries.map(([key]) => key), hasAdminSession(req))) {
    return res.status(401).json({ error: 'Admin sign-in is required to save this app data.' });
  }
  if (Buffer.byteLength(JSON.stringify(data), 'utf8') > maxStateBytes) {
    return res.status(413).json({ error: 'MongoDB update exceeds the 4.5 MB limit.' });
  }

  try {
    await writeAppState(AppState.db, Object.fromEntries(entries));
    res.json({ persistence: 'mongodb', saved: true });
  } catch (error) {
    next(error);
  }
});

router.get('/communitynotes', async (req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected.' });
  }
  try {
    const filter = hasAdminSession(req) ? {} : { approved: true };
    const notes = await AppState.db.collection('communitynotes')
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    res.json({
      notes: notes.map(({ _id, ...note }) => ({ id: _id, ...note }))
    });
  } catch (error) {
    next(error);
  }
});

router.post('/communitynotes', publicSubmissionLimiter, async (req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected; the note was not saved.' });
  }

  const author = typeof req.body?.author === 'string' ? req.body.author.trim() : '';
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!author || author.length > 120 || !text || text.length > 2000) {
    return res.status(400).json({ error: 'A name (up to 120 characters) and note (up to 2,000 characters) are required.' });
  }

  try {
    const note = {
      _id: randomUUID(),
      author,
      date: new Date().toISOString().slice(0, 10),
      text,
      approved: hasAdminSession(req),
      createdAt: new Date()
    };
    await AppState.db.collection('communitynotes').insertOne(note);
    const { _id, ...savedNote } = note;
    res.status(201).json({ note: { id: _id, ...savedNote } });
  } catch (error) {
    next(error);
  }
});

router.put('/communitynotes/:id/approve', requireAdminSession, async (req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected; the note was not updated.' });
  }
  try {
    const result = await AppState.db.collection('communitynotes').updateOne(
      { _id: req.params.id },
      { $set: { approved: true, updatedAt: new Date() } }
    );
    if (!result.matchedCount) {
      return res.status(404).json({ error: 'The note was not found.' });
    }
    res.json({ saved: true });
  } catch (error) {
    next(error);
  }
});

router.get('/contacts', requireAdminSession, async (_req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected.' });
  }
  try {
    const contacts = await AppState.db.collection('contacts')
      .find({})
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    res.json({
      contacts: contacts.map(({ _id, ...contact }) => ({ id: _id, ...contact }))
    });
  } catch (error) {
    next(error);
  }
});

router.post('/contacts', publicSubmissionLimiter, async (req, res, next) => {
  if (AppState.db.readyState !== 1) {
    return res.status(503).json({ error: 'MongoDB is not connected; the message was not saved.' });
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!name || name.length > 120 || !phone || phone.length > 40 || !message || message.length > 3000) {
    return res.status(400).json({ error: 'Name, phone (up to 40 characters), and message (up to 3,000 characters) are required.' });
  }

  try {
    const contact = {
      _id: randomUUID(),
      name,
      phone,
      message,
      createdAt: new Date()
    };
    await AppState.db.collection('contacts').insertOne(contact);
    res.status(201).json({ saved: true });
  } catch (error) {
    next(error);
  }
});

router.post('/ai/generate', requireAdminSession, async (req, res, next) => {
  const { kind, prompt, provider = 'auto' } = req.body || {};
  const maxPromptLength = kind === 'translation' ? 7000 : 4000;
  if (!Object.hasOwn(aiSchemas, kind) || typeof prompt !== 'string' || !prompt.trim() || prompt.length > maxPromptLength) {
    return res.status(400).json({ error: `A supported generation kind and prompt (up to ${maxPromptLength.toLocaleString()} characters) are required.` });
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
