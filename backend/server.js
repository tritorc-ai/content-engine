/* Content Engine backend. Local, no dependencies (Node 18+).
   Serves Content-Engine.html with API_BASE pointed at itself, stores data and secrets in ./data, and reads ERP Next, Search Console and others.
   Listens on 127.0.0.1 only. Secrets never go to the browser: the page only gets the last 4 characters. */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const ROOT = __dirname;
try { for (const l of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch {}
const PORT = +process.env.PORT || 8787;
const HTML = process.env.HTML_PATH || path.join(ROOT, '..', 'Content-Engine.html');
const ORIGIN = process.env.PUBLIC_URL || ('http://localhost:' + PORT), SELF = 'http://127.0.0.1:' + PORT;
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data'); fs.mkdirSync(DATA, { recursive: true });
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return d; } };
const wr = (f, o) => fs.writeFileSync(path.join(DATA, f), JSON.stringify(o, null, 1));

const COLL = ['docs', 'ideas', 'voc', 'compAds', 'compPosts', 'queries', 'pages', 'trends', 'library', 'events', 'cp', 'inputs', 'engage', 'sources'];
const SECRET_KEYS = new Set(['key', 'secret', 'clientSecret', 'adsToken', 'token', 'appSecret', 'webhook', 'metaToken', 'serpKey', 'shared']);
let DB = rd('db.json', {}); COLL.forEach(c => DB[c] = DB[c] || []); DB.settings = DB.settings || {};
let SEC = rd('secrets.json', {});
const saveDB = () => wr('db.json', DB), saveSec = () => wr('secrets.json', SEC);

// First run: take ERP Next details from .env into the connection, so the Connections screen shows it.
if (!SEC.erpnext && process.env.ERPNEXT_KEY) {
  SEC.erpnext = { sites: [{ id: 's1', name: process.env.ERPNEXT_NAME || 'ERP Next', url: (process.env.ERPNEXT_URL || '').replace(/\/$/, ''), key: process.env.ERPNEXT_KEY, secret: process.env.ERPNEXT_SECRET || '' }], test: null };
  saveSec();
}

// Service account present: show the Google row as set (the page needs a client ID and secret to call it ready; the real login is the key file).
if (fs.existsSync(path.join(DATA, 'google-service-account.json')) && !SEC.google) {
  const sa = JSON.parse(fs.readFileSync(path.join(DATA, 'google-service-account.json'), 'utf8'));
  SEC.google = { vals: { clientId: sa.client_email, gscSite: 'https://tritorc.com/' }, secrets: { clientSecret: 'service-account-key-file' }, test: null }; saveSec();
}
// Zendesk: OAuth client from .env; the access token is stored after the one-time sign-in.
const ZD_SUB = process.env.ZENDESK_SUBDOMAIN, ZD_ID = process.env.ZENDESK_CLIENT_ID, ZD_SECRET = process.env.ZENDESK_CLIENT_SECRET;
if (ZD_SUB && !SEC.zendesk) { SEC.zendesk = { vals: { sub: ZD_SUB }, secrets: {}, test: null }; saveSec(); }
if (process.env.RUNO_API_KEY && !SEC.runo) { SEC.runo = { vals: {}, secrets: { key: process.env.RUNO_API_KEY }, test: null }; saveSec(); }
const hint = v => v ? '••••' + (String(v).length >= 8 ? String(v).slice(-4) : '') : '';
function view(id) {
  const s = SEC[id] || {}, hints = {};
  for (const k in s.secrets || {}) hints[k] = hint(s.secrets[k]);
  return { vals: s.vals || {}, hints, sites: (s.sites || []).map(x => ({ id: x.id, name: x.name, url: x.url, keyHint: hint(x.key), secretHint: hint(x.secret) })), test: s.test || null };
}
const sec = (id, k) => ((SEC[id] || {}).secrets || {})[k], val = (id, k) => ((SEC[id] || {}).vals || {})[k];

/* ---------- ERP Next (read only) ---------- */
const erpSite = () => (SEC.erpnext && SEC.erpnext.sites || [])[0];
async function erpGet(p, params) {
  const x = erpSite(); if (!x || !x.url) throw new Error('ERP Next address is not set. Add it on the Connections screen or as ERPNEXT_URL in .env');
  const r = await fetch(x.url.replace(/\/$/, '') + p + (params ? '?' + new URLSearchParams(params) : ''), { headers: { Authorization: `token ${x.key}:${x.secret}` } });
  if (!r.ok) throw new Error('ERP Next answered ' + r.status);
  return r.json();
}
async function erpCustomers() {
  const amt = (DB.settings.erp && DB.settings.erp.amount) || 'net_total';
  const j = await erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(['name', 'customer', 'customer_name', 'posting_date', 'net_total', 'grand_total', 'is_return', 'currency']), filters: JSON.stringify([['docstatus', '=', 1]]), limit_page_length: 0, order_by: 'posting_date asc' });
  const by = new Map();
  for (const i of j.data || []) {
    const c = by.get(i.customer) || { customer: i.customer, name: i.customer_name, currency: i.currency, lastDate: '', lastAmount: 0, total: 0, invoices: 0 };
    const a = +i[amt] || 0; c.total += a;
    if (!i.is_return) { c.invoices++; if (i.posting_date >= c.lastDate) { c.lastDate = i.posting_date; c.lastAmount = a; } }
    by.set(i.customer, c);
  }
  const now = new Date();
  return [...by.values()].map(c => {
    let m = null; if (c.lastDate) { const d = new Date(c.lastDate); m = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth() - (now.getDate() < d.getDate() ? 1 : 0); }
    return { ...c, monthsAgo: m, total: Math.round(c.total * 100) / 100 };
  }).sort((a, b) => b.total - a.total);
}

async function erpSalesSeries(from, to, gran) {
  const amt = (DB.settings.erp && DB.settings.erp.amount) || 'net_total';
  const j = await erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(['posting_date', amt]), filters: JSON.stringify([['docstatus', '=', 1], ['posting_date', '>=', from], ['posting_date', '<=', to]]), limit_page_length: 0 });
  const m = new Map();
  for (const i of j.data || []) { const k = bucket(i.posting_date, gran); m.set(k, (m.get(k) || 0) + (+i[amt] || 0)); }
  return [...m.entries()].sort().map(([t, v]) => ({ t, v: Math.round(v) }));
}

/* ---------- Google (Search Console) ---------- */
let gTok = { t: '', exp: 0 };
const SA_FILE = path.join(DATA, 'google-service-account.json');
async function googleToken() {
  if (gTok.t && Date.now() < gTok.exp - 60000) return gTok.t;
  if (fs.existsSync(SA_FILE)) { // service account: sign a JWT with the private key and swap it for an access token
    const sa = JSON.parse(fs.readFileSync(SA_FILE, 'utf8')), now = Math.floor(Date.now() / 1000), b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
    const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(sa.private_key, 'base64url');
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig }) });
    const j = await r.json(); if (!r.ok) throw new Error('Google refused the service account: ' + (j.error_description || j.error));
    gTok = { t: j.access_token, exp: Date.now() + j.expires_in * 1000 }; return gTok.t;
  }
  const rt = sec('google', 'refreshToken'); if (!rt) throw new Error('Google is not signed in yet. Press Sign in on the Google row.');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: val('google', 'clientId'), client_secret: sec('google', 'clientSecret'), refresh_token: rt, grant_type: 'refresh_token' }) });
  const j = await r.json(); if (!r.ok) throw new Error('Google refused the token: ' + (j.error_description || j.error));
  gTok = { t: j.access_token, exp: Date.now() + j.expires_in * 1000 }; return gTok.t;
}
const pad = n => String(n).padStart(2, '0');
function bucket(ds, g) {
  const [y, m, d] = ds.split('-').map(Number), dt = new Date(Date.UTC(y, m - 1, d));
  if (g === 'week') { dt.setUTCDate(dt.getUTCDate() - ((dt.getUTCDay() + 6) % 7)); return dt.toISOString().slice(0, 10); }
  return g === 'month' ? `${y}-${pad(m)}-01` : ds;
}
async function gscSeries(metric, from, to, gran) {
  const site = val('google', 'gscSite') || 'https://tritorc.com/'; if (!site) throw new Error('Set the Search Console site on the Google row');
  const tok = await googleToken();
  const r = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate: from, endDate: to, dimensions: ['date'], rowLimit: 25000 }) });
  const j = await r.json(); if (!r.ok) throw new Error('Search Console: ' + ((j.error && j.error.message) || r.status));
  const m = new Map();
  for (const row of j.rows || []) { const k = bucket(row.keys[0], gran), e = m.get(k) || { s: 0, n: 0 }; e.s += metric === 'clicks' ? row.clicks : row.position; e.n++; m.set(k, e); }
  return [...m.entries()].sort().map(([t, e]) => ({ t, v: metric === 'clicks' ? e.s : Math.round(e.s / e.n * 10) / 10 }));
}

