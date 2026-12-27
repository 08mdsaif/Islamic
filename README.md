# Islamic Portal (MERN)

The app is a React/Vite client with an Express API and MongoDB persistence.
Editable app data is loaded from MongoDB and held in memory while the page is open;
it is not written to browser localStorage. Admin changes are saved to MongoDB
collections as they are made.

## Setup

1. Install Node.js 20.19+ and MongoDB (local or Atlas).
2. If `.env` does not already exist, copy `.env.example` to `.env`:

   ```powershell
   if (!(Test-Path .env)) { Copy-Item .env.example .env }
   ```

   Keep any existing `.env` file and update it rather than overwriting it.
3. Configure `MONGODB_URI`, `ADMIN_ACCESS_CODE`, and a strong `SESSION_SECRET`.
   Set `GEMINI_API_KEY` for Gemini AI and `GROQ_API_KEY` for automatic fallback.
   The server tries these stable Gemini models in order:
   `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, and `gemini-3.6-flash`,
   then switches to Groq (`openai/gpt-oss-20b`) if Gemini is unavailable or
   rejects the key. These Gemini models currently list free-tier access; quotas
   and availability depend on your Google AI Studio account. Groq usage may be
   subject to its own rate limits or charges. API keys are read only by the
   server and are never sent to or stored in browser storage.
   To enable the fallback, create a key at [Groq Console](https://console.groq.com/keys),
   add it as `GROQ_API_KEY=your_key` in the project-root `.env` file, then restart
   the server. Never add provider keys to client-side code or commit `.env`.
   In Admin AI settings, choose **Auto (fallback)**, **Gemini**, or **Groq**.
   The choice is saved in that browser; explicit Gemini/Groq choices do not switch
   providers if the selected one fails.
4. Install dependencies and start both development servers:

   ```powershell
   npm install
   npm run dev
   ```

5. Open `http://localhost:5173`.

MongoDB must be available to open the app; when it is unavailable, the app pauses
instead of accepting changes that would only exist in the browser. App data writes
for published content and confidential settings require an admin session. Global
display preferences and public submissions are saved directly to MongoDB.
Unapproved community notes and contact messages are visible only to admins.
The API listens on port `3001` by default.

Topics, articles, daily Ayat/Hadith, the editable family tree, festivals, sheets,
library items, and settings are stored in the `topics`, `word_docs`,
`reference_data`, `festivals`,
`sheets`, `library_items`, and `settings` collections. Public notes, contact
submissions, and admin-only meeting/member data use `communitynotes`, `contacts`,
`secretmeetings`, and `secret_members`. These collections are in the
`islamic_portal` database.
Monthly Sheet and Important Topics text cells are auto-translated into Hindi,
Urdu, and English after typing pauses or when a cell loses focus; the translated
values update the same row. Library items are translated when saved, and article
titles and bodies are translated when published. These translations use the
configured server-side AI provider and are saved through the normal MongoDB
flow; translation errors are shown instead of silently reporting success.
Uploaded files are limited to 3 MB so their encoded data fits within MongoDB save limits; uploaded PDFs open in the in-page preview.
Existing browser data is imported when an admin signs in and cleared from browser
storage only after MongoDB confirms the save. Legacy `app_state` data is migrated
into the domain collections on admin sign-in. GPS and secret meeting/member data
are returned only to an authenticated admin.
The Qibla bearing uses the selected city or GPS coordinates. Live compass
orientation requires a supported phone sensor, browser permission, and a secure
context (HTTPS; localhost is allowed). The calculated bearing remains visible
when live orientation is unavailable.

## Production

```powershell
npm run build
$env:NODE_ENV = "production"
npm start
```

The Express server serves the built Vite app and API from the same origin. Keep
`.env` private; it is excluded from version control. In production, serve the app
over HTTPS so the admin session cookie is marked secure.

## Deploy to Vercel

1. Import the GitHub repository into Vercel with this project as the root directory.
2. Add `MONGODB_URI`, `ADMIN_ACCESS_CODE`, `SESSION_SECRET`, and the AI provider
   keys you use (`GEMINI_API_KEY` and/or `GROQ_API_KEY`) in the Vercel project's
   Environment Variables for Preview and Production. Do not upload `.env`.
3. Configure MongoDB to accept connections from your Vercel deployment.
4. Deploy. `vercel.json` builds the Vite client into `dist` and routes `/api/*`
   requests to the Express function.
