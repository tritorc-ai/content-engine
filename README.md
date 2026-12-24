# Content Engine

A local Content Recommendation Engine for marketing teams: a small Node server plus a single-page app.
It reads your document library and live data, then tells you what to publish next, drafts it, and watches what competitors do.

- **Recommendations**: ideas per channel (LinkedIn, Instagram, Blog, Video, Facebook, Google Ads, Meta Ads, WhatsApp, Email), built from the document library and live data. "RAG based" ideas come from library passages; "Rules based" ones come from connected sources.
- **Draft with AI**: structured drafts (Groq, or a local template that only rearranges library facts), with library photos, logo and badges, and per-slide photo choice.
- **Library**: PDFs and other files stored on disk, records and extracted text in MongoDB Atlas.
- **Competitor watch**: reads only the LinkedIn, Instagram and YouTube links saved for each competitor, plus their websites and news, and compares what they do with what we publish.
- **Markets & personas**: pick a location (all markets, a region such as GCC, or a country) and see which library buyer personas and industry playbooks match what that location really searches, reads, buys and asks about; what to publish for them; and which website folder (`/country/language/`) to publish in. Reads GA4, Search Console, ERP Next and Runo by country, plus the live sitemap and pages of the website. A source that is not connected shows as not available and adds nothing. Backend: `backend/geo.js`.
- **Whole-engine API**: `GET /api/terminal/health` (no key), `/api/terminal/content-engine` (summary) and `/api/terminal/content-engine/full` (everything: collections, library, recommendations, Markets, Runo, Zendesk, Google Ads, Meta, ERP customers, changes). Key in `Authorization: Bearer` or `X-API-Key`, stored as `CE_TERMINAL_KEY=` in `/etc/tritorc-content-engine-terminal.env` (mode 640) or made in the Markets tab. Options on `/full`: `sections=`, `days=`, `markets=full`, `text=1`, `fresh=1`. Anything named like a secret, token, password or key is shown as `[hidden]`. Backend: `backend/terminal.js`.
- **Markets API**: `GET /api/markets` returns everything the Markets tab shows as one JSON document, for other systems. It needs an API key (`Authorization: Bearer <key>` or `X-API-Key: <key>`), not a browser login. Admins create and revoke keys under "API access" at the bottom of the Markets tab; only a hash is stored, and the key is shown once. Options: `loc` (`ALL`, a region such as `gcc`, a country such as `AE`; leave out for every market), `days` (7 to 400, default 90) or `from` and `to`, `compact=1` for headline data only, `fresh=1` to re-read the sources. A key opens this one endpoint only.
- **Customer questions, Overview and Reports**: Zendesk, Runo, ERP Next, Search Console and GA4, with period selector and Excel, PDF and text downloads.
- **Summary email**: a digest built from the same data. An admin chooses how often, the day, the time (India) and the dates it covers.

## Layout

```
Content-Engine.html      the page (served by the backend)
backend/
  server.js              HTTP server, login and users, connectors, reports
  recs.js                recommendation engine and drafting
  compwatch.js           competitor scanning
  compintel.js           competitor comparison for the Competitor watch tab
  digest.js              summary email
  schedule.js            when it goes out and which dates it covers
  library.js             document library (files on disk, records in MongoDB)
  media.js, pdfimg.js    pictures from library documents
  .env.example           settings template
```

## Run it

Requires Node 18 or newer.

```
cd backend
npm install
copy .env.example .env      (Windows)  /  cp .env.example .env
node server.js
```

Open http://localhost:8791/ (or the port you set). On the first start the app creates an `admin` user and writes a one-time password to `backend/data/ADMIN-TEMP-PASSWORD.txt`; you must change it at first sign-in.

Paste the MongoDB Atlas connection string in the Library tab to turn the library on. Optional: install `pdftotext` (poppler) so PDFs can be read.

## Secrets and data

Nothing secret belongs in this repository. API keys go in `backend/.env`, and the app keeps its own state (users, sessions, connector tokens, library files, scan results) in `backend/data/`. Both are in `.gitignore`. The server listens on this computer only, and keys are never sent to the browser (the page only sees the last four characters).
