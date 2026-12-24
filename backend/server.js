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

/* Planning calendar hand-off: tell the social dashboard when a post is approved (and as it moves on).
   Does nothing unless CALENDAR_HOOK_URL is set (CALENDAR_HOOK_SECRET is sent too when set). Failures are logged and never block saving. */
async function notifyCalendar(idea) {
  const url = process.env.CALENDAR_HOOK_URL, key = process.env.CALENDAR_HOOK_SECRET;
  if (url && ['approved', 'production', 'published', 'measured'].includes(idea.status)) {
    try {
      const r = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, key ? { 'x-webhook-secret': key } : {}), body: JSON.stringify({ id: idea.id, topic: idea.topic, dueDate: idea.dueDate || '', channels: idea.channels || [], status: idea.status }), signal: AbortSignal.timeout(10000) });
      if (r.ok === false) console.log('calendar hook: the dashboard answered ' + r.status);
    } catch (e) { console.log('calendar hook: ' + e.message); }
  }
}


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

/* Search Console -> Search & trends tab and Recommendations (queries, pages, quick-win ideas) */
const TKMAP = [[/torque/i, 'torque-wrench'], [/tension/i, 'bolt-tensioner'], [/expander/i, 'tube-expander'], [/boring/i, 'line-boring'], [/flange/i, 'flange'], [/hot.?tap/i, 'hot-tap'], [/calibrat/i, 'calibration'], [/cutting|bevel/i, 'pipe-cutting'], [/heat/i, 'bolt-heating'], [/wind|turbine/i, 'wind-bolting']];
const tkOf = t => { const m = TKMAP.find(([r]) => r.test(t)); return m ? m[1] : ''; };
let searchAt = 0;
async function gscRows(dim, a, b, limit) {
  const site = val('google', 'gscSite') || 'https://tritorc.com/', tok = await googleToken();
  const r = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate: a, endDate: b, dimensions: [dim], rowLimit: limit }) });
  const j = await r.json(); if (!r.ok) throw new Error('Search Console: ' + ((j.error && j.error.message) || r.status)); return j.rows || [];
}
async function gscQuery(body) { // any Search Console query (several dimensions at once), used by the Markets tab
  const site = val('google', 'gscSite') || 'https://tritorc.com/', tok = await googleToken();
  const r = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error('Search Console: ' + ((j.error && j.error.message) || r.status)); return j.rows || [];
}
async function syncSearch(force) {
  if (!force && Date.now() - searchAt < 3600000) return; searchAt = Date.now();
  const d = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  const [qs, pg, pgPrev] = await Promise.all([gscRows('query', d(31), d(3), 200), gscRows('page', d(31), d(3), 50), gscRows('page', d(59), d(32), 200)]);
  DB.queries = DB.queries.filter(x => !String(x.id).startsWith('gsc-'));
  const rows = qs.map((r, i) => ({ id: 'gsc-q' + i, q: r.keys[0], tk: tkOf(r.keys[0]), vol: r.impressions, impr: r.impressions, clicks: r.clicks, pos: Math.round(r.position * 10) / 10, cpc: 0, rise: 0, ranks: {} }));
  DB.queries.push(...rows);
  const prev = new Map(pgPrev.map(r => [r.keys[0], r.clicks]));
  DB.pages = DB.pages.filter(x => !String(x.id).startsWith('gsc-'));
  DB.pages.push(...pg.map((r, i) => ({ id: 'gsc-p' + i, url: r.keys[0].replace(/^https?:\/\/[^/]+/, '') || '/', clicks: r.clicks, prev: prev.get(r.keys[0]) || 0 })).filter(p => p.prev > 0));
  const have = new Set(DB.ideas.map(i => i.id));
  rows.filter(r => r.pos >= 8 && r.pos <= 20 && r.impr >= 30 && !/tritorc/i.test(r.q)).sort((a, b) => b.impr - a.impr).slice(0, 8).forEach(r => {
    const id = 'gsc-i-' + r.id.slice(5); if (have.has(id)) return;
    DB.ideas.push({ id, topic: 'Content for "' + r.q + '"', vertical: '', region: 'Global', lang: 'en', product: TKN_NAME[r.tk] || '', tk: r.tk, source: 'search', evidence: r.impr + ' impressions in 28 days, average position ' + r.pos + ', ' + r.clicks + ' clicks', ev: { vol: r.impr, voc: 0, comp: 0, aov: 0, days: null }, ovr: {}, effort: 3, channels: ['Website', 'LinkedIn'], status: 'suggested', dueDate: '', landing: '' });
  });
  saveDB();
}
let chanAt = 0;
async function syncChannels(force) {
  if (!force && Date.now() - chanAt < 3600000) return; chanAt = Date.now();
  const have = new Set(DB.ideas.map(i => i.id)), add = (id, o) => { if (have.has(id)) return; have.add(id); DB.ideas.push({ id, vertical: '', region: 'Global', lang: 'en', product: '', tk: '', source: 'search', ovr: {}, effort: 3, status: 'suggested', dueDate: '', landing: '', ...o, ev: { vol: 0, voc: 0, comp: 0, aov: 0, days: null, ...(o.ev || {}) } }); };
  const d = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  // GA4: paid-search landing pages that get visits but no key events
  try {
    const prop = val('google', 'ga4') || '299470332', tok = await googleToken();
    const r = await fetch('https://analyticsdata.googleapis.com/v1beta/properties/' + prop + ':runReport', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ dateRanges: [{ startDate: d(30), endDate: d(1) }], dimensions: [{ name: 'sessionDefaultChannelGroup' }, { name: 'landingPage' }], metrics: [{ name: 'sessions' }, { name: 'keyEvents' }], limit: 200 }) });
    const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || r.status);
    const rows = (j.rows || []).map(x => ({ ch: x.dimensionValues[0].value, page: x.dimensionValues[1].value, ses: +x.metricValues[0].value, ke: +x.metricValues[1].value }));
    rows.filter(x => /paid search/i.test(x.ch) && x.ses >= 15 && x.ke === 0).sort((a, b) => b.ses - a.ses).slice(0, 3).forEach(x => add('ga-ps-' + Buffer.from(x.page).toString('hex').slice(0, 24), { topic: 'Rework the ad landing page ' + x.page, source: 'search', evidence: x.ses + ' paid-search visits in 30 days and no leads (GA4)', ev: { vol: x.ses }, channels: ['Google Ads', 'Website'], landing: x.page }));
    rows.filter(x => /organic search/i.test(x.ch) && x.page !== '(not set)' && x.ses >= 30 && x.ke === 0).sort((a, b) => b.ses - a.ses).slice(0, 2).forEach(x => add('ga-os-' + Buffer.from(x.page).toString('hex').slice(0, 24), { topic: 'Add a clear enquiry step to ' + x.page, source: 'search', evidence: x.ses + ' organic visits in 30 days and no leads (GA4)', ev: { vol: x.ses }, channels: ['Website', 'Google Ads'], landing: x.page }));
  } catch (e) { console.log('ideas GA4: ' + e.message); }
  // Meta ads: best and weakest campaigns in the last 30 days
  try {
    const acct = val('meta', 'adAccount');
    const j = await metaGet('/act_' + acct + '/insights', { level: 'campaign', fields: 'campaign_id,campaign_name,spend,impressions,clicks,ctr', time_range: JSON.stringify({ since: d(30), until: d(1) }), limit: 50 });
    // only campaigns that are switched on now and spent money in the last 7 days (old, finished campaigns are not worth copying or fixing)
    let live = null;
    try { const st = await metaGet('/act_' + acct + '/campaigns', { fields: 'id,effective_status', limit: 200 }); live = new Set((st.data || []).filter(x => x.effective_status === 'ACTIVE').map(x => x.id)); } catch (e) { console.log('ideas Meta status: ' + e.message); }
    const recent = new Set(); try { const r7 = await metaGet('/act_' + acct + '/insights', { level: 'campaign', fields: 'campaign_id,spend', time_range: JSON.stringify({ since: d(7), until: d(1) }), limit: 50 }); (r7.data || []).filter(x => +x.spend > 0).forEach(x => recent.add(x.campaign_id)); } catch (e) { console.log('ideas Meta 7d: ' + e.message); }
    const c = (j.data || []).map(x => ({ id: x.campaign_id, n: x.campaign_name, sp: +x.spend, im: +x.impressions, cl: +x.clicks, ctr: +x.ctr })).filter(x => x.im >= 500 && recent.has(x.id) && (!live || live.has(x.id)));
    c.sort((a, b) => b.ctr - a.ctr).slice(0, 2).forEach(x => add('mt-top-' + x.id, { topic: 'Make more creative like the Meta campaign "' + x.n + '"', source: 'competitor', evidence: 'Best click rate: ' + x.ctr.toFixed(2) + '% on ' + x.im + ' impressions, spend ' + x.sp.toFixed(0) + ' (Meta, last 30 days)', ev: { vol: x.im }, channels: ['Meta Ads', 'Facebook'] }));
    c.filter(x => x.sp > 0).sort((a, b) => a.ctr - b.ctr).slice(0, 1).forEach(x => add('mt-low-' + x.id, { topic: 'Refresh the weak Meta campaign "' + x.n + '"', source: 'competitor', evidence: 'Lowest click rate: ' + x.ctr.toFixed(2) + '% on ' + x.im + ' impressions, spend ' + x.sp.toFixed(0) + ' (Meta, last 30 days)', ev: { vol: x.im }, channels: ['Meta Ads', 'Facebook'] }));
    // drop Meta suggestions that no longer qualify (paused, finished or no recent spend), unless someone already picked them up
    const okIds = new Set(c.flatMap(x => ['mt-top-' + x.id, 'mt-low-' + x.id])); DB.ideas = DB.ideas.filter(i => !/^mt-(top|low)-/.test(i.id) || i.status !== 'suggested' || okIds.has(i.id));
  } catch (e) { console.log('ideas Meta: ' + e.message); }
  // Zendesk: unanswered chat enquiries -> email / WhatsApp follow-up
  try {
    await zdSeries('2000-01-01', '2999-01-01', 'month'); const open = zdMeta.status.open || 0, c30 = zdCache.dates.filter(x => x >= d(30)).length;
    if (open >= 10) add('zd-open-followup', { topic: 'Follow-up email series for unresolved website chat enquiries', source: 'voc', evidence: open + ' chat conversations are still open in Zendesk, ' + c30 + ' new in the last 30 days', ev: { voc: Math.min(open, 20), vol: 0 }, channels: ['Email', 'WhatsApp'] });
  } catch (e) { console.log('ideas Zendesk: ' + e.message); }
  // ERP Next: valuable customers who stopped buying -> win-back email
  try {
    const rows = await erpCustomers(), lapsed = rows.filter(c => c.monthsAgo != null && c.monthsAgo >= 12 && c.total > 0).sort((a, b) => b.total - a.total);
    if (lapsed.length) add('erp-winback', { topic: 'Win-back email to ' + lapsed.length + ' lapsed customers', source: 'catalog', evidence: lapsed.length + ' customers have not bought in 12+ months; top: ' + (lapsed[0].name || lapsed[0].customer) + ' (' + Math.round(lapsed[0].total / 1e5) + ' L net value, ERP Next)', ev: { aov: Math.round(lapsed[0].total / Math.max(1, lapsed[0].invoices)) }, channels: ['Email', 'WhatsApp'] });
  } catch (e) { console.log('ideas ERP: ' + e.message); }
  saveDB();
}
const INTENTS = [[/price|pricing|quot|cost|rate|buy|purchase|order|po/, 'rfq', 'price and quote requests'], [/rent|hire|rental/, 'question', 'rental and hire'], [/deliver|shipping|lead time|stock|availab|dispatch/, 'question', 'delivery and availability'], [/catalog|brochure|datasheet|spec|size|capacity|range|model|which|how|what/, 'question', 'specifications and selection'], [/repair|service|calibrat|maintenance|warranty|spare|complain|problem|issue/, 'objection', 'service, repair and problems']];
const zdClass = {};
async function syncVoc() {
  await zdSeries('2000-01-01', '2999-01-01', 'month');
  const c90 = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10), c45 = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10), c135 = new Date(Date.now() - 135 * 864e5).toISOString().slice(0, 10), g = new Map();
  const recent = zdRecs.filter(r => r.d >= c135 && !(r.id in zdClass));
  for (let i = 0; i < recent.length; i += 5) await Promise.all(recent.slice(i, i + 5).map(async r => { // read the visitor's own messages, keep only the topic label, drop the text
    try { const j = await zdGet('/api/v2/tickets/' + r.id + '/comments.json?per_page=10'); const txt = (j.comments || []).map(c => String(c.plain_body || c.body || '')).join(' ').toLowerCase(); zdClass[r.id] = { tk: tkOf(txt), it: INTENTS.find(([re]) => re.test(txt)) || null }; } catch (e) { zdClass[r.id] = { tk: '', it: null }; }
  }));
  for (const r of zdRecs) {
    if (r.d < c135) continue;
    const { tk, it } = zdClass[r.id] || { tk: '', it: null }; if (!tk && !it) continue;
    const key = tk + '|' + (it ? it[2] : 'general'), e = g.get(key) || { tk, it, n: 0, recent: 0, prior: 0 };
    if (r.d >= c90) e.n++; if (r.d >= c45) e.recent++; else if (r.d >= c90) e.prior++; g.set(key, e);
  }
  DB.voc = DB.voc.filter(v => !String(v.id).startsWith('zd-'));
  for (const [key, e] of g) if (e.n > 0) DB.voc.push({ id: 'zd-' + key.replace(/[^a-z0-9]+/gi, '-'), tk: e.tk, topic: (TKN_NAME[e.tk] || 'General') + ': ' + (e.it ? e.it[2] : 'enquiries'), product: TKN_NAME[e.tk] || '', type: e.it ? e.it[1] : 'question', count: e.n, chg: e.prior ? Math.round((e.recent - e.prior) / e.prior * 100) : 0, region: 'Global', lang: 'en', srcs: { outlook: 0, zendesk: e.n, runo: 0, gmb: 0 } });
  const tot90 = zdRecs.filter(r => r.d >= c90).length, named = DB.voc.filter(v => String(v.id).startsWith('zd-')).reduce((a, v) => a + v.count, 0), rest = Math.max(0, tot90 - named), p45 = zdRecs.filter(r => r.d >= c90 && r.d < c45).length, r45 = zdRecs.filter(r => r.d >= c45).length;
  if (rest) DB.voc.push({ id: 'zd-no-topic', tk: '', topic: 'Website chat: visitor opened a chat but did not state a topic', product: '', type: 'question', count: rest, chg: p45 ? Math.round((r45 - p45) / p45 * 100) : 0, region: 'Global', lang: 'en', srcs: { outlook: 0, zendesk: rest, runo: 0, gmb: 0 } });
  saveDB();
}
/* ---------- Runo calls (read only: call logs, counts and durations, no recordings or notes) ---------- */
let runoCache = { at: 0, v: null };
const CC = { 91: 'India', 971: 'UAE', 966: 'Saudi Arabia', 20: 'Egypt', 234: 'Nigeria', 1: 'North America', 44: 'United Kingdom', 49: 'Germany', 974: 'Qatar', 968: 'Oman', 965: 'Kuwait', 973: 'Bahrain', 27: 'South Africa', 61: 'Australia', 65: 'Singapore', 60: 'Malaysia', 62: 'Indonesia', 92: 'Pakistan', 94: 'Sri Lanka', 880: 'Bangladesh', 977: 'Nepal', 7: 'Russia', 86: 'China', 33: 'France', 39: 'Italy', 34: 'Spain', 31: 'Netherlands', 55: 'Brazil', 52: 'Mexico', 254: 'Kenya', 212: 'Morocco', 213: 'Algeria', 962: 'Jordan', 964: 'Iraq', 98: 'Iran', 90: 'Turkey', 81: 'Japan', 82: 'South Korea', 66: 'Thailand', 84: 'Vietnam', 63: 'Philippines' };
const regionOf = ph => { const n = String(ph || '').replace(/\D/g, ''); for (const L of [3, 2, 1]) if (CC[n.slice(0, L)]) return CC[n.slice(0, L)]; return 'Other'; };
async function runoGet(p) { for (let a = 0; ; a++) { const r = await fetch('https://api.runo.in/v1' + p, { headers: { 'Auth-Key': sec('runo', 'key') || '' } }); if (r.status === 429 && a < 3) { await new Promise(s => setTimeout(s, 1500 * (a + 1))); continue; } const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Runo answered ' + r.status); return j; } }
let runoErr = { at: 0, m: '' };
async function runoCalls() { // a Runo failure must not break other screens: reuse the last good data, and do not hammer Runo after an error
  if (runoCache.v && Date.now() - runoCache.at < 600000) return runoCache.v;
  if (runoErr.at && Date.now() - runoErr.at < 120000) { if (runoCache.v) return runoCache.v; throw new Error(runoErr.m); }
  try { const v = await runoCallsLoad(); runoErr = { at: 0, m: '' }; return v; } catch (e) { runoErr = { at: Date.now(), m: e.message }; if (runoCache.v) return runoCache.v; throw e; }
}
async function runoCallsLoad() {
  const days = []; for (let n = 1; n <= 30; n++) days.push(new Date(Date.now() - n * 864e5).toISOString().slice(0, 10));
  const all = [], byDay = {};
  for (let i = 0; i < days.length; i += 3) await Promise.all(days.slice(i, i + 3).map(async d => { for (let pg = 1; pg <= 20; pg++) { const j = await runoGet('/call/logs?pageNo=' + pg + '&date=' + d), rows = (j.data && j.data.data) || []; rows.forEach(x => all.push({ d, du: +x.duration || 0, ty: x.type, by: x.calledBy, rg: regionOf(x.phoneNumber) })); if (rows.length < 100) break; } }));
  const conn = all.filter(x => x.du > 0), agents = {}; all.forEach(x => { agents[x.by || 'unknown'] = (agents[x.by || 'unknown'] || 0) + 1; all.forEach; });
  all.forEach(x => byDay[x.d] = (byDay[x.d] || 0) + 1);
  runoCache = { at: Date.now(), v: { list: all, total: all.length, connected: conn.length, unanswered: all.length - conn.length, outgoing: all.filter(x => x.ty === 'outgoing').length, incoming: all.filter(x => x.ty === 'incoming').length, avgSeconds: conn.length ? Math.round(conn.reduce((a, x) => a + x.du, 0) / conn.length) : 0, byDay: Object.entries(byDay).sort(), agents: Object.entries(agents).sort((a, b) => b[1] - a[1]), regions: Object.entries(conn.reduce((m, x) => (m[x.rg] = (m[x.rg] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]), regionsAll: Object.entries(all.reduce((m, x) => (m[x.rg] = (m[x.rg] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]) } };
  return runoCache.v;
}
let runoStatus = [];
let runoIx = { at: 0, v: null };
async function runoInteractions() {
  if (runoIx.v && Date.now() - runoIx.at < 1800000) return runoIx.v;
  const out = [];
  for (let n = 1; n <= 90; n += 6) await Promise.all(Array.from({ length: 6 }, (_, k) => n + k).filter(x => x <= 90).map(async n2 => { const d = new Date(Date.now() - n2 * 864e5).toISOString().slice(0, 10); for (let pg = 1; pg <= 10; pg++) { let j; try { j = await runoGet('/crm/interactions?pageNo=' + pg + '&date=' + d); } catch { break; } const rows = (j.data && j.data.data) || []; rows.forEach(x => { const txt = String(x.notes || '').toLowerCase(), f = {}; (x.userFields || []).forEach(u => f[u.name] = u.value); out.push({ d, tk: tkOf(txt), it: INTENTS.find(([re]) => re.test(txt)) || null, hasNote: !!txt, status: f.Status || '', source: f.Source || '', country: ((x.customer || {}).company || {}).address ? (((x.customer.company.address.country) || '')) : '' }); }); if (rows.length < 100) break; } }));
  runoIx = { at: Date.now(), v: out }; return out;
}
/* ---------- Google Ads, read through GA4 (campaign cost, clicks, impressions, leads) ---------- */
let gadsCache = { at: 0, v: null };
async function ga4Run(body) {
  const prop = val('google', 'ga4') || '299470332', tok = await googleToken();
  const r = await fetch('https://analyticsdata.googleapis.com/v1beta/properties/' + prop + ':runReport', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json(); if (!r.ok) throw new Error('GA4: ' + ((j.error && j.error.message) || r.status)); return j.rows || [];
}
async function googleAds(days) {
  days = days || 30; if (gadsCache.v && gadsCache.v.days === days && Date.now() - gadsCache.at < 600000) return gadsCache.v;
  const range = [{ startDate: days + 'daysAgo', endDate: 'yesterday' }], events = DB.settings.leadEvents || ['form_submit', 'phone_click'];
  const [a, l, dly] = await Promise.all([
    ga4Run({ dateRanges: range, dimensions: [{ name: 'sessionGoogleAdsCampaignName' }], metrics: [{ name: 'advertiserAdCost' }, { name: 'advertiserAdClicks' }, { name: 'advertiserAdImpressions' }, { name: 'sessions' }], limit: 100 }),
    ga4Run({ dateRanges: range, dimensions: [{ name: 'sessionCampaignName' }], metrics: [{ name: 'eventCount' }], dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: events } } }, limit: 100 }),
    ga4Run({ dateRanges: range, dimensions: [{ name: 'date' }, { name: 'sessionGoogleAdsCampaignName' }], metrics: [{ name: 'advertiserAdCost' }], limit: 10000 })
  ]);
  const leads = new Map(l.map(r => [r.dimensionValues[0].value, +r.metricValues[0].value]));
  const camps = a.map(r => { const n = r.dimensionValues[0].value, cost = +r.metricValues[0].value, clicks = +r.metricValues[1].value, impr = +r.metricValues[2].value, ses = +r.metricValues[3].value, ld = leads.get(n) || 0; return { name: n, cost: Math.round(cost), clicks, impr, sessions: ses, leads: ld, cpc: clicks ? Math.round(cost / clicks) : 0, costPerLead: ld ? Math.round(cost / ld) : null }; }).filter(c => c.name !== '(not set)' && (c.cost || c.clicks)).sort((x, y) => y.cost - x.cost);
  const t = camps.reduce((m, c) => ({ cost: m.cost + c.cost, clicks: m.clicks + c.clicks, impr: m.impr + c.impr, leads: m.leads + c.leads }), { cost: 0, clicks: 0, impr: 0, leads: 0 });
  gadsCache = { at: Date.now(), v: { days, totals: { ...t, cpc: t.clicks ? Math.round(t.cost / t.clicks) : 0, costPerLead: t.leads ? Math.round(t.cost / t.leads) : null }, campaigns: camps, byDay: Object.entries(dly.reduce((m, r) => { const d = r.dimensionValues[0].value.replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3'); m[d] = (m[d] || 0) + (+r.metricValues[0].value); return m; }, {})).map(([d, v]) => [d, Math.round(v)]).sort() } };
  return gadsCache.v;
}
/* ---------- Facebook posts -> Library ("Pieces published"), series and change feed ---------- */
let fbAt = 0;
async function syncPosts(force) {
  if (!force && Date.now() - fbAt < 1800000) return; fbAt = Date.now();
  const page = val('meta', 'pages'), pt = (await metaGet('/' + page, { fields: 'access_token' })).access_token; if (!pt) throw new Error('no page token');
  const r = await fetch('https://graph.facebook.com/v21.0/' + page + '/published_posts?' + new URLSearchParams({ fields: 'id,created_time,message,permalink_url,reactions.summary(true).limit(0),comments.summary(true).limit(0),shares', limit: '100', access_token: pt }));
  const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || r.status);
  DB.library = DB.library.filter(x => !String(x.id).startsWith('fb-'));
  for (const p of j.data || []) { const msg = String(p.message || '').replace(/s+/g, ' ').trim(), tk = tkOf(msg), eng = ((p.reactions || {}).summary || {}).total_count || 0, cm = ((p.comments || {}).summary || {}).total_count || 0, sh = (p.shares || {}).count || 0;
    DB.library.push({ id: 'fb-' + p.id, title: msg ? msg.slice(0, 90) : 'Facebook post (no text)', tk, product: TKN_NAME[tk] || '', channel: 'Facebook', lang: 'en', region: 'Global', campaign: '', hook: '', published: String(p.created_time).slice(0, 10), reach: 0, clicks: 0, leads: 0, quotes: 0, quoteValue: 0, orders: 0, revenue: 0, eng: eng + cm + sh, url: p.permalink_url }); }
  saveDB();
}
let adsAt = 0;
async function syncMetaAds(force) { // each Meta ad creative counts as a published piece on the Meta Ads channel
  if (!force && Date.now() - adsAt < 1800000) return; adsAt = Date.now();
  const acct = val('meta', 'adAccount'), j = await metaGet('/act_' + acct + '/ads', { fields: 'id,name,created_time,campaign{name}', limit: 500 });
  DB.library = DB.library.filter(x => !String(x.id).startsWith('mad-'));
  for (const a of j.data || []) { const tk = tkOf(a.name + ' ' + ((a.campaign || {}).name || '')); DB.library.push({ id: 'mad-' + a.id, title: 'Meta ad: ' + a.name, tk, product: TKN_NAME[tk] || '', channel: 'Meta Ads', lang: 'en', region: 'Global', campaign: (a.campaign || {}).name || '', hook: '', published: String(a.created_time).slice(0, 10), reach: 0, clicks: 0, leads: 0, quotes: 0, quoteValue: 0, orders: 0, revenue: 0 }); }
  saveDB();
}
let blogAt = 0;
async function syncBlog(force) { // blog posts from tritorc.com/blog: title and the date shown on each card
  if (!force && Date.now() - blogAt < 3600000) return; blogAt = Date.now();
  const r = await fetch('https://tritorc.com/blog', { headers: { 'User-Agent': 'Mozilla/5.0 ContentEngine' } }); if (!r.ok) throw new Error('blog ' + r.status);
  const h = (await r.text()).split(String.fromCharCode(92) + '"').join('"'), pos = []; let p = 0;
  while ((p = h.indexOf('"slug":"', p)) >= 0) { pos.push(p); p += 8; }
  DB.library = DB.library.filter(x => !String(x.id).startsWith('web-'));
  const seen = new Set();
  pos.forEach((a, i) => { const seg = h.slice(a, pos[i + 1] || a + 6000), sl = /"slug":"([^"]+)/.exec(seg), ti = /"title":"([^"]+)/.exec(seg), up = /"updatedOn":"(20[0-9][0-9]-[0-9][0-9]-[0-9][0-9])/.exec(seg); if (!sl || !ti || !up || /demo/.test(sl[1]) || seen.has(sl[1])) return; seen.add(sl[1]); const title = ti[1].split(String.fromCharCode(92) + 'u0026').join('&'), tk = tkOf(title);
    DB.library.push({ id: 'web-' + sl[1], title, tk, product: TKN_NAME[tk] || '', channel: 'Website', lang: 'en', region: 'Global', campaign: '', hook: '', published: up[1], reach: 0, clicks: 0, leads: 0, quotes: 0, quoteValue: 0, orders: 0, revenue: 0, url: 'https://tritorc.com/blog/' + sl[1] }); });
  saveDB();
}

let compAt = 0;
const AUCTION = [ // Google Ads auction insights, India hydraulic torque wrench campaigns, 8 Nov to 7 Dec 2026 (read from the Ads UI)
  { d: 'amazon.in', is: '13.87%', ov: '18.50%' }, { d: 'tubecleaner.co.in', is: '13.85%', ov: '22.69%' }, { d: 'torcstark.com', is: '10.46%', ov: '16.19%' },
  { d: 'hytorc.com', is: 'under 10%', ov: '12.94%' }, { d: 'torquemaster.in', is: 'under 10%', ov: '9.92%' }];
async function syncCompetitors(force) { // competitor blog posts (torcstark feed, real dates) and ads that show against ours
  if (!force && Date.now() - compAt < 3600000) return; compAt = Date.now();
  DB.compPosts = DB.compPosts.filter(x => !String(x.id).startsWith('cw-'));
  DB.compAds = DB.compAds.filter(x => !String(x.id).startsWith('cw-'));
  try {
    const r = await fetch('https://torcstark.com/blog/feed', { headers: { 'User-Agent': 'Mozilla/5.0 ContentEngine' } });
    if (r.ok) { const x = await r.text(); for (const m of x.matchAll(/<item>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>[\s\S]*?<pubDate>([^<]+)/g)) {
      const title = m[1].trim().split('&#8211;').join('-').split('&amp;').join('&').split('&#8217;').join("'"), date = new Date(m[2]).toISOString().slice(0, 10);
      DB.compPosts.push({ id: 'cw-torcstark-' + date + '-' + title.length, comp: 'torcstark.com', channel: 'Website', title, date, eng: 0, tk: tkOf(title) }); } }
  } catch (e) { console.log('comp feed: ' + e.message); }
  const today = new Date().toISOString().slice(0, 10);
  AUCTION.forEach(a => DB.compAds.push({ id: 'cw-ad-' + a.d, comp: a.d, plat: 'Google Ads', angle: 'Bids on the same searches as our hydraulic torque wrench ads (impression share ' + a.is + ', overlap with us ' + a.ov + ')', fmt: 'Search', start: today, live: 'yes', landing: 'https://' + a.d, regions: 'India', tk: 'torque-wrench' }));
  saveDB();
}
async function changesFeed(from, to) {
  const out = [];
  try { await syncPosts(); await syncBlog(); await syncMetaAds(); DB.library.filter(x => x.published >= from && x.published <= to).forEach(x => out.push({ date: x.published, type: 'Content', text: 'Published on ' + x.channel + ': ' + x.title, link: x.url })); } catch (e) { console.log('changes posts: ' + e.message); }
  try { const j = await erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(['name', 'customer', 'posting_date', 'net_total']), filters: JSON.stringify([['docstatus', '=', 1], ['posting_date', '>=', from], ['posting_date', '<=', to], ['net_total', '>=', 1000000]]), limit_page_length: 100 }); (j.data || []).forEach(i => out.push({ date: i.posting_date, type: 'Sales', text: 'Large order: ' + i.customer + ', ' + (i.net_total / 1e5).toFixed(1) + ' L (ERP Next)' })); } catch (e) { console.log('changes erp: ' + e.message); }
  try { const acct = val('meta', 'adAccount'), j = await metaGet('/act_' + acct + '/campaigns', { fields: 'name,created_time,status', limit: 100 }); (j.data || []).filter(c => String(c.created_time).slice(0, 10) >= from && String(c.created_time).slice(0, 10) <= to).forEach(c => out.push({ date: String(c.created_time).slice(0, 10), type: 'Ads', text: 'Meta campaign created: ' + c.name })); } catch (e) { console.log('changes meta: ' + e.message); }
  try { await zdSeries('2000-01-01', '2999-01-01', 'day'); const m = {}; zdCache.dates.forEach(d => { if (d >= from && d <= to) m[d] = (m[d] || 0) + 1; }); Object.entries(m).filter(([, n]) => n >= 8).forEach(([d, n]) => out.push({ date: d, type: 'Support', text: n + ' website chats opened in one day (Zendesk)' })); } catch (e) { console.log('changes zendesk: ' + e.message); }
  try { const rc = await runoCalls(), m = {}; rc.list.forEach(x => { if (x.d >= from && x.d <= to) m[x.d] = (m[x.d] || 0) + 1; }); Object.entries(m).filter(([, n]) => n >= 45).forEach(([d, n]) => out.push({ date: d, type: 'Calls', text: n + ' calls on one day (Runo)' })); } catch (e) { console.log('changes runo: ' + e.message); }
  try { await syncSearch(); DB.pages.forEach(p => { const c = p.prev ? (p.clicks - p.prev) / p.prev * 100 : 0; if (p.prev >= 10 && Math.abs(c) >= 40 && to >= new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10)) out.push({ date: to, type: 'Search', text: p.url + ' clicks ' + (c > 0 ? 'up ' : 'down ') + Math.round(Math.abs(c)) + '% against the 28 days before (Search Console)' }); }); } catch (e) { }
  return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
const TKN_NAME = { 'torque-wrench': 'Hydraulic torque wrenches', 'bolt-tensioner': 'Bolt tensioners', 'tube-expander': 'Tube expanders', 'line-boring': 'Onsite machining', flange: 'Flange management', 'hot-tap': 'Hot tapping', calibration: 'Calibration services', 'pipe-cutting': 'Pipe cutting and bevelling', 'bolt-heating': 'Bolt heating', 'wind-bolting': 'Wind turbine bolting' };

/* GA4: events counted as a lead (change with PUT /settings {"leadEvents":[...]}) */
async function ga4Leads(from, to, gran) {
  const prop = val('google', 'ga4') || '299470332', events = DB.settings.leadEvents || ['form_submit', 'phone_click'];
  const tok = await googleToken();
  const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${prop}:runReport`, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ dateRanges: [{ startDate: from, endDate: to }], dimensions: [{ name: 'date' }], metrics: [{ name: 'eventCount' }], dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: events } } }, limit: 10000 }) });
  const j = await r.json(); if (!r.ok) throw new Error('GA4: ' + ((j.error && j.error.message) || r.status));
  const m = new Map();
  for (const row of j.rows || []) { const d = row.dimensionValues[0].value, k = bucket(`${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, gran); m.set(k, (m.get(k) || 0) + +row.metricValues[0].value); }
  return [...m.entries()].sort().map(([t, v]) => ({ t, v }));
}

/* ---------- Meta (Facebook, Instagram, ads), read only with the system user token ---------- */
async function metaGet(p, params) {
  const t = sec('meta', 'token'); if (!t) throw new Error('Meta access token is not saved');
  const r = await fetch('https://graph.facebook.com/v21.0' + p + '?' + new URLSearchParams({ ...params, access_token: t }));
  const j = await r.json(); if (!r.ok) throw new Error('Meta: ' + ((j.error && j.error.message) || r.status));
  return j;
}
async function metaSummary(days) {
  const page = val('meta', 'pages'), acct = val('meta', 'adAccount'), out = { page: null, ads: null, errors: [] };
  const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10), until = new Date().toISOString().slice(0, 10);
  try { out.page = await metaGet('/' + page, { fields: 'name,fan_count,followers_count' }); } catch (e) { out.errors.push('page: ' + e.message); }
  try { const j = await metaGet('/act_' + acct + '/insights', { fields: 'spend,impressions,reach,clicks,cpc,cpm,actions', time_range: JSON.stringify({ since, until }) }); out.ads = (j.data || [])[0] || { note: 'No ad activity in this period' }; } catch (e) { out.errors.push('ads: ' + e.message); }
  return out;
}

/* ---------- Zendesk (read only) ---------- */
async function zdRefresh() {
  const rt = sec('zendesk', 'refreshToken'); if (!rt) throw new Error('Zendesk session expired. Open /oauth/zendesk/start to sign in again');
  const r = await fetch('https://' + ZD_SUB + '.zendesk.com/oauth/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: rt, client_id: ZD_ID, client_secret: ZD_SECRET, scope: 'tickets:read' }) });
  const j = await r.json(); if (!r.ok) throw new Error('Zendesk refresh failed: ' + (j.error_description || j.error || r.status));
  const S = SEC.zendesk.secrets; S.token = j.access_token; if (j.refresh_token) S.refreshToken = j.refresh_token; saveSec();
}
async function zdGet(p, retry) {
  const t = sec('zendesk', 'token'); if (!t) throw new Error('Zendesk is not signed in. Open /oauth/zendesk/start');
  const r = await fetch('https://' + ZD_SUB + '.zendesk.com' + p, { headers: { Authorization: 'Bearer ' + t } });
  if (r.status === 401 && !retry) { await zdRefresh(); return zdGet(p, true); }
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Zendesk answered ' + r.status + ' ' + (j.error || ''));
  return j;
}
async function zdSummary() {
  const c = await zdGet('/api/v2/tickets/count.json');
  const t = await zdGet('/api/v2/tickets.json?per_page=100&sort_by=created_at&sort_order=desc');
  const tags = {}; for (const x of t.tickets || []) for (const g of x.tags || []) tags[g] = (tags[g] || 0) + 1;
  return { count: c.count, recent: (t.tickets || []).map(x => ({ id: x.id, subject: x.subject, status: x.status, created: x.created_at, tags: x.tags })), topTags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 20) };
}

let zdCache = { at: 0, dates: [] }, zdMeta = { status: {}, channel: {} }, zdRecs = [];
async function zdSeries(from, to, gran) {
  if (Date.now() - zdCache.at > 600000) {
    const dates = []; zdMeta = { status: {}, channel: {} }; zdRecs = []; let url = '/api/v2/tickets.json?page[size]=100&sort_by=created_at';
    for (let n = 0; url && n < 100; n++) { const j = await zdGet(url); for (const t of j.tickets || []) { dates.push(String(t.created_at).slice(0, 10)); zdRecs.push({ id: t.id, rq: t.requester_id, d: String(t.created_at).slice(0, 10), x: String(t.description || t.subject || '').toLowerCase().slice(0, 600) }); (zdMeta.status[t.status] = (zdMeta.status[t.status] || 0) + 1); const ch = (t.via && t.via.channel) || 'unknown'; zdMeta.channel[ch] = (zdMeta.channel[ch] || 0) + 1; } url = j.meta && j.meta.has_more && j.links && j.links.next ? j.links.next.replace(/^https:\/\/[^/]+/, '') : ''; }
    zdCache = { at: Date.now(), dates };
  }
  const m = new Map();
  for (const d of zdCache.dates) if (d >= from && d <= to) { const k = bucket(d, gran); m.set(k, (m.get(k) || 0) + 1); }
  return [...m.entries()].sort().map(([t, v]) => ({ t, v }));
}

/* ---------- connection tests ---------- */
async function testConn(id) {
  try {
    if (id === 'erpnext') { const j = await erpGet('/api/method/frappe.auth.get_logged_user'); return { ok: true, message: 'Connected as ' + j.message }; }
    if (id === 'claude') { const r = await fetch('https://api.anthropic.com/v1/models', { headers: { 'x-api-key': sec('claude', 'key') || '', 'anthropic-version': '2023-06-01' } }); return r.ok ? { ok: true, message: 'Anthropic accepted the key' } : { ok: false, message: 'Anthropic answered ' + r.status }; }
    if (id === 'meta') {
      if (sec('meta', 'token') && val('meta', 'pages')) { const j = await metaGet('/' + val('meta', 'pages'), { fields: 'name,fan_count' }); return { ok: true, message: `Connected to Page "${j.name}" (${j.fan_count ?? '?'} followers)` }; }
      const r = await fetch(`https://graph.facebook.com/${val('meta', 'appId')}?access_token=${val('meta', 'appId')}|${sec('meta', 'appSecret')}`); return r.ok ? { ok: true, message: 'Meta accepted the app ID and secret (no access token yet)' } : { ok: false, message: 'Meta answered ' + r.status };
    }
    if (id === 'google') { await googleToken(); return { ok: true, message: 'Google sign-in works' + (val('google', 'gscSite') ? '' : ' (Search Console site not set)') }; }
    if (id === 'zendesk') { const c = await zdGet('/api/v2/tickets/count.json'); return { ok: true, message: 'Connected to Zendesk (' + (c.count && c.count.value) + ' tickets)' }; }
    if (id === 'runo') { const j = await runoGet('/process'); return { ok: true, message: 'Connected to Runo (' + ((j.data || []).length) + ' process)' }; }
    if (id === 'pagespeed') { const r = await fetch('https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=https://tritorc.com&key=' + encodeURIComponent(sec('pagespeed', 'key') || '')); return r.ok ? { ok: true, message: 'PageSpeed accepted the key' } : { ok: false, message: 'PageSpeed answered ' + r.status }; }
  } catch (e) { return { ok: false, message: e.message }; }
  return { ok: false, message: 'Saved. A live test is not built for this service yet.' };
}

/* ---------- AI connector ---------- */
async function connector(name, action, body) {
  if (name === 'ai' && action === 'content-brief') {
    const key = sec('claude', 'key'); if (!key) throw new Error('Set the Claude API key on the Connections screen');
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: val('claude', 'model') || 'claude-sonnet-5-5', max_tokens: 1500, messages: [{ role: 'user', content: 'Write a short content brief (audience, angle, outline, call to action) for this idea:\n\n' + (body.text || JSON.stringify(body.idea)) }] }) });
    const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'Claude answered ' + r.status);
    return { text: (j.content || []).map(c => c.text || '').join('') };
  }
  throw Object.assign(new Error('Connector ' + name + '/' + action + ' is not built yet'), { status: 501 });
}

/* ---------- http ---------- */
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const send = (res, code, body, type) => { res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const readBody = req => new Promise(ok => { let d = ''; req.on('data', c => d += c); req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch { ok({}); } }); });

const LIB = require('./library.js')({ DATA, send });
const RECS = require('./recs.js')({ send, getDB: () => DB, LIB, cw: () => DIGEST.cw });
const DIGEST = require('./digest.js')({ rd, wr, send, readBody, ga4Run, DB: () => DB, gscSeries, gscRows, erpSalesSeries, ga4Leads, googleAds, runoCalls, zdSeries, zdDates: () => zdCache.dates, erpGet, sec, val });
const GEO = require('./geo.js')({ dataDir: DATA, send, ga4Run, gscQuery, erpGet, runoCalls, runoInteractions, knowledge: () => RECS.knowledge(), competitors: () => RECS.competitors(), leadEvents: () => DB.settings.leadEvents, tkLabel: TKN_NAME });
const TERM = require('./terminal.js')({ send, origin: ORIGIN, getDB: () => DB, COLL, GEO, RECS, LIB, runoCalls, zdSummary, googleAds, metaSummary, erpCustomers, changesFeed, uiKey: req => apiKeyAuth(req),
  connections: () => { const o = {}; for (const id of Object.keys(SEC)) { const v = view(id); o[id] = { configured: !!(Object.keys(v.vals || {}).length || Object.keys(v.hints || {}).length || (v.sites || []).length), lastTest: v.test ? { ok: !!v.test.ok, at: v.test.at } : null }; } return o; } });
/* ===== LOGIN, USERS AND ACCESS CONTROL ===== */
const ALLTABS = ['overview', 'recs', 'markets', 'voc', 'comp', 'search', 'library', 'pipeline', 'calendar', 'live', 'perf', 'handoff', 'sources', 'connections'];
const TEMPFILE = path.join(DATA, 'ADMIN-TEMP-PASSWORD.txt');
let USERS = rd('users.json', []);
const saveUsers = () => wr('users.json', USERS);
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const genPw = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'; return Array.from(crypto.randomBytes(12), b => a[b % a.length]).join('') + '#7'; };
const mkUser = (o, pw, must) => { const salt = crypto.randomBytes(16).toString('hex'); return { id: crypto.randomBytes(6).toString('hex'), username: String(o.username).trim().toLowerCase(), name: String(o.name || o.username).trim(), email: String(o.email || '').trim().toLowerCase(), role: o.role === 'admin' ? 'admin' : 'user', tabs: (o.tabs || []).filter(t => ALLTABS.includes(t)), disabled: false, mustChange: must !== false, salt, hash: hashPw(pw, salt), created: new Date().toISOString() }; };
const pubUser = u => ({ id: u.id, username: u.username, name: u.name, email: u.email || '', role: u.role, tabs: u.role === 'admin' ? ALLTABS.concat(['users', 'weekly']) : u.tabs, disabled: !!u.disabled, mustChange: !!u.mustChange, created: u.created });
if (!USERS.length) {
  const pw = genPw(); USERS = [mkUser({ username: 'admin', name: 'Admin', role: 'admin' }, pw, true)]; saveUsers();
  fs.writeFileSync(TEMPFILE, 'Content Engine first login\r\nUsername: admin\r\nTemporary password: ' + pw + '\r\nYou must change it at first login. This file is deleted once you do.\r\n');
  console.log('First start: admin temporary password written to ' + TEMPFILE);
}
let SESS = rd('sessions.json', {});
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
/* API keys: read-only machine access to GET /api/markets. Only a hash is kept, the key itself is shown once when an admin creates it. */
let APIKEYS = rd('apikeys.json', []);
const saveKeys = () => wr('apikeys.json', APIKEYS);
const keyFails = { n: 0, t: 0 };
let keySaved = 0;
const apiKeyOf = req => { const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers['authorization'] || '')); return String(m ? m[1] : (req.headers['x-api-key'] || '')).trim(); };
function apiKeyAuth(req) {
  const k = apiKeyOf(req); if (!k) return null;
  const h = sha(k), rec = APIKEYS.find(x => x.hash === h); if (!rec) return null;
  rec.last = new Date().toISOString(); if (Date.now() - keySaved > 60000) { keySaved = Date.now(); saveKeys(); }
  return rec;
}
const saveSess = () => { const now = Date.now(); for (const k of Object.keys(SESS)) if (SESS[k].exp < now) delete SESS[k]; wr('sessions.json', SESS); };
const cookieOf = req => { const m = /(?:^|;\s*)ce_session=([a-f0-9]+)/.exec(req.headers.cookie || ''); return m ? m[1] : ''; };
const userOf = req => { const t = cookieOf(req); const s = t && SESS[sha(t)]; if (!s || s.exp < Date.now()) return null; const u = USERS.find(x => x.id === s.uid); return u && !u.disabled ? u : null; };
const setCookie = (res, v, age) => res.setHeader('Set-Cookie', 'ce_session=' + v + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + age + (ORIGIN.startsWith('https') ? '; Secure' : ''));
const fails = {};
const strong = pw => typeof pw === 'string' && pw.length >= 10 && /[A-Za-z]/.test(pw) && /[0-9]/.test(pw);
const adminCount = () => USERS.filter(u => u.role === 'admin' && !u.disabled).length;
/* Email sign-in codes (otp.js), sent from the mailbox set up on the Summary email tab. A code from the person's own inbox stands in for a temporary password. */
const OTP = require('./otp.js')({ app: 'TRITORC Content Engine', users: () => USERS, active: u => !u.disabled, ready: DIGEST.mailReady, mail: DIGEST.sendMail });
const viaCode = req => (SESS[sha(cookieOf(req))] || {}).via === 'otp';
const asUser = (u, byCode) => byCode ? { ...pubUser(u), mustChange: false } : pubUser(u);
const ipOf = req => String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress; // last entry = the address Caddy saw
// returns the signed-in user, or null after having answered the request itself
async function authGate(req, res, p, M) {
  if (M === 'GET' && (p === '/' || p === '/index.html')) return {};
  if (M === 'POST' && p === '/auth/login') {
    const b = await readBody(req), name = String(b.username || '').trim().toLowerCase(), f = fails[name] || { n: 0, t: 0 };
    if (f.n >= 5 && Date.now() - f.t < 600000) { send(res, 429, { error: 'Too many attempts. Try again in 10 minutes.' }); return null; }
    const u = USERS.find(x => x.username === name);
    const ok = u && !u.disabled && crypto.timingSafeEqual(Buffer.from(hashPw(b.password || '', u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
    if (!ok) { fails[name] = { n: f.n + 1, t: Date.now() }; send(res, 401, { error: 'Wrong username or password.' }); return null; }
    delete fails[name]; const tok = crypto.randomBytes(32).toString('hex'); SESS[sha(tok)] = { uid: u.id, exp: Date.now() + 12 * 3600000 }; saveSess(); setCookie(res, tok, 43200);
    send(res, 200, { user: pubUser(u) }); return null;
  }
  if (M === 'GET' && p === '/auth/otp') { send(res, 200, { on: OTP.on() }); return null; }
  if (M === 'POST' && p === '/auth/otp/send') { const b = await readBody(req), r = OTP.send(b.email, ipOf(req)); send(res, r.status, r.body); return null; }
  if (M === 'POST' && p === '/auth/otp/verify') {
    const b = await readBody(req), r = OTP.verify(b.email, b.code, ipOf(req)); if (!r.user) { send(res, r.status, { error: r.error }); return null; }
    const tok = crypto.randomBytes(32).toString('hex'); SESS[sha(tok)] = { uid: r.user.id, exp: Date.now() + 12 * 3600000, via: 'otp' }; saveSess(); setCookie(res, tok, 43200);
    send(res, 200, { user: asUser(r.user, true) }); return null;
  }
  if (M === 'GET' && /^\/oauth\/\w+\/callback$/.test(p)) return {};
  const U = userOf(req);
  if (!U) { send(res, 401, { error: 'login' }); return null; }
  if (M === 'POST' && p === '/auth/logout') { delete SESS[sha(cookieOf(req))]; saveSess(); setCookie(res, '', 0); send(res, 200, { ok: true }); return null; }
  if (M === 'GET' && p === '/auth/me') { send(res, 200, { user: asUser(U, viaCode(req)) }); return null; }
  if (M === 'POST' && p === '/auth/password') {
    const b = await readBody(req);
    if (hashPw(b.current || '', U.salt) !== U.hash) { send(res, 400, { error: 'Current password is wrong.' }); return null; }
    if (!strong(b.next)) { send(res, 400, { error: 'New password needs 10+ characters with letters and numbers.' }); return null; }
    if (b.next === b.current) { send(res, 400, { error: 'Pick a password different from the temporary one.' }); return null; }
    U.salt = crypto.randomBytes(16).toString('hex'); U.hash = hashPw(b.next, U.salt); U.mustChange = false; saveUsers();
    const keep = sha(cookieOf(req)); for (const k of Object.keys(SESS)) if (SESS[k].uid === U.id && k !== keep) delete SESS[k]; saveSess();
    if (U.username === 'admin') try { fs.unlinkSync(TEMPFILE); } catch { }
    send(res, 200, { user: pubUser(U) }); return null;
  }
  if (U.mustChange && !viaCode(req)) { send(res, 403, { error: 'change-password' }); return null; }
  const adminOnly = p.startsWith('/digest') || p.startsWith('/users') || p.startsWith('/connections') || p.startsWith('/oauth/') || (M === 'PUT' && p === '/settings');
  if (adminOnly && U.role !== 'admin') { send(res, 403, { error: 'Admin only.' }); return null; }
  let m;
  if (p === '/users' && M === 'GET') { send(res, 200, USERS.map(pubUser)); return null; }
  if (p === '/users' && M === 'POST') {
    const b = await readBody(req), name = String(b.username || '').trim().toLowerCase();
    if (!/^[a-z0-9._@+-]{3,60}$/.test(name)) { send(res, 400, { error: 'Username: 3 to 60 letters, numbers or . _ @ + -' }); return null; }
    if (USERS.some(x => x.username === name)) { send(res, 400, { error: 'That username already exists.' }); return null; }
    const em = OTP.check(b.email); if (em.error) { send(res, 400, { error: em.error }); return null; }
    const pw = b.password || genPw(); if (!strong(pw)) { send(res, 400, { error: 'Temporary password needs 10+ characters with letters and numbers.' }); return null; }
    const nu = mkUser(b, pw, true); USERS.push(nu); saveUsers(); send(res, 200, { user: pubUser(nu), tempPassword: pw }); return null;
  }
  if ((m = p.match(/^\/users\/(\w+)(\/reset)?$/))) {
    const t = USERS.find(x => x.id === m[1]); if (!t) { send(res, 404, { error: 'No such user.' }); return null; }
    if (m[2] && M === 'POST') { const pw = genPw(); t.salt = crypto.randomBytes(16).toString('hex'); t.hash = hashPw(pw, t.salt); t.mustChange = true; saveUsers(); for (const k of Object.keys(SESS)) if (SESS[k].uid === t.id) delete SESS[k]; saveSess(); send(res, 200, { user: pubUser(t), tempPassword: pw }); return null; }
    if (M === 'PATCH') {
      const b = await readBody(req), wasAdmin = t.role === 'admin' && !t.disabled;
      if (b.email != null) { const em = OTP.check(b.email, t.id); if (em.error) { send(res, 400, { error: em.error }); return null; } t.email = em.email; }
      if (b.name != null) t.name = String(b.name).trim() || t.name;
      if (b.role) t.role = b.role === 'admin' ? 'admin' : 'user';
      if (Array.isArray(b.tabs)) t.tabs = b.tabs.filter(x => ALLTABS.includes(x));
      if (b.disabled != null) t.disabled = !!b.disabled;
      if (wasAdmin && adminCount() < 1) { t.role = 'admin'; t.disabled = false; send(res, 400, { error: 'There must be at least one active admin.' }); return null; }
      if (t.disabled) for (const k of Object.keys(SESS)) if (SESS[k].uid === t.id) delete SESS[k];
      saveUsers(); saveSess(); send(res, 200, pubUser(t)); return null;
    }
    if (M === 'DELETE') {
      if (t.id === U.id) { send(res, 400, { error: 'You cannot delete yourself.' }); return null; }
      USERS = USERS.filter(x => x.id !== t.id); saveUsers(); for (const k of Object.keys(SESS)) if (SESS[k].uid === t.id) delete SESS[k]; saveSess(); send(res, 200, { ok: true }); return null;
    }
  }
  return U;
}

let bootAt = 0, booting = false; try { if (DB.library.length) bootAt = fs.statSync(path.join(DATA, 'db.json')).mtimeMs; } catch { }
http.createServer(async (req, res) => {
  const u = new URL(req.url, ORIGIN), p = u.pathname, q = Object.fromEntries(u.searchParams), M = req.method;
  try {
    if (p.startsWith('/api/terminal/') && await TERM.route(req, res, p, M, q)) return; // whole-engine machine access, see terminal.js
    if (p === '/api/markets') { // machine access with an API key, no browser login
      if (M !== 'GET') return send(res, 405, { error: 'Use GET.' });
      if (keyFails.n >= 20 && Date.now() - keyFails.t < 600000) return send(res, 429, { error: 'Too many wrong keys. Try again in 10 minutes.' });
      if (!apiKeyAuth(req) && !TERM.keyOk(req)) { keyFails.n = (Date.now() - keyFails.t < 600000 ? keyFails.n : 0) + 1; keyFails.t = Date.now(); return send(res, 401, { error: 'A valid API key is required. Send it as "Authorization: Bearer <key>" or "X-API-Key: <key>". An admin creates keys at the bottom of the Markets tab.' }); }
      keyFails.n = 0; const r = await GEO.apiMarkets(q); return send(res, r.status, r.body);
    }
    const AU = await authGate(req, res, p, M); if (!AU) return;
    if (p.startsWith('/digest') && await DIGEST.route(req, res, p, M)) return;
    if (p.startsWith('/recs') && await RECS.route(req, res, p, M, AU)) return;
    if (p === '/geo/api-keys' || p.startsWith('/geo/api-keys/')) { // admins manage the keys
      if (AU.role !== 'admin') return send(res, 403, { error: 'Admin only.' });
      if (M === 'GET' && p === '/geo/api-keys') return send(res, 200, { keys: APIKEYS.map(k => ({ id: k.id, name: k.name, prefix: k.prefix, created: k.created, by: k.by, last: k.last || null })) });
      if (M === 'POST' && p === '/geo/api-keys') {
        const b = await readBody(req), name = String(b.name || '').trim().slice(0, 60);
        if (!name) return send(res, 400, { error: 'Give the key a name.' });
        if (APIKEYS.length >= 10) return send(res, 400, { error: 'There are already 10 keys. Revoke one first.' });
        const key = 'cek_' + crypto.randomBytes(24).toString('hex'), rec = { id: crypto.randomBytes(5).toString('hex'), name, hash: sha(key), prefix: key.slice(0, 8), created: new Date().toISOString(), by: AU.username };
        APIKEYS.push(rec); saveKeys(); return send(res, 200, { id: rec.id, name, key });
      }
      const km = p.match(/^\/geo\/api-keys\/(\w+)$/);
      if (M === 'DELETE' && km) { const n = APIKEYS.length; APIKEYS = APIKEYS.filter(k => k.id !== km[1]); if (APIKEYS.length === n) return send(res, 404, { error: 'No such key.' }); saveKeys(); return send(res, 200, { ok: true }); }
    }
    if (p.startsWith('/geo') && await GEO.route(req, res, p, M, AU)) return;
    if (p.startsWith('/library') && await LIB.route(req, res, p, M, AU)) return;
    if (M === 'GET' && (p === '/' || p === '/index.html')) { let h = fs.readFileSync(HTML, 'utf8'); h = h.replace('API_BASE:""', 'API_BASE:location.origin'); return send(res, 200, h, 'text/html; charset=utf-8'); }
    if (M === 'GET' && p === '/bootstrap' && !q.fresh && bootAt) { if (Date.now() - bootAt > 300000 && !booting) { booting = true; fetch(SELF + '/bootstrap?fresh=1', { headers: { cookie: req.headers.cookie || '' } }).catch(() => { }).finally(() => { booting = false; }); } return send(res, 200, DB); }
    if (M === 'GET' && p === '/bootstrap') { try { await syncSearch(); } catch (e) { console.log('syncSearch: ' + e.message); } try { await syncPosts(); } catch (e) { console.log('posts: ' + e.message); } try { await syncBlog(); } catch (e) { console.log('blog: ' + e.message); } try { await syncMetaAds(); } catch (e) { console.log('metaads: ' + e.message); } try { await syncVoc(); } catch (e) { console.log('syncVoc: ' + e.message); } try { const rc = await runoCalls(); DB.voc = DB.voc.filter(v => !String(v.id).startsWith('runo-')); rc.regions.forEach(([rg, n]) => DB.voc.push({ id: 'runo-r-' + rg.replace(/\W+/g, '-'), tk: '', topic: 'Phone calls answered from ' + rg + ' (topic not available: Runo AI analysis is out of credits)', product: '', type: 'question', count: n, chg: 0, region: rg, lang: 'en', srcs: { outlook: 0, zendesk: 0, runo: n, gmb: 0 } })); saveDB(); } catch (e) { console.log('runo: ' + e.message); } try {
    const ix = await runoInteractions(); DB.voc = DB.voc.filter(v => !String(v.id).startsWith('rx-'));
    const g = new Map(); for (const x of ix) { if (!x.tk && !x.it) continue; const key = x.tk + '|' + (x.it ? x.it[2] : 'general'), e = g.get(key) || { tk: x.tk, it: x.it, n: 0 }; e.n++; g.set(key, e); }
    for (const [key, e] of g) DB.voc.push({ id: 'rx-' + key.replace(/[^a-z0-9]+/gi, '-'), tk: e.tk, topic: (TKN_NAME[e.tk] || 'General') + ': ' + (e.it ? e.it[2] : 'enquiries') + ' (sales call notes)', product: TKN_NAME[e.tk] || '', type: e.it ? e.it[1] : 'question', count: e.n, chg: 0, region: 'Global', lang: 'en', srcs: { outlook: 0, zendesk: 0, runo: e.n, gmb: 0 } });
    const st = {}; ix.forEach(x => { if (x.status) st[x.status] = (st[x.status] || 0) + 1; }); runoStatus = Object.entries(st).sort((a, b) => b[1] - a[1]);
    saveDB(); console.log('runo interactions: ' + ix.length + ', with notes ' + ix.filter(x => x.hasNote).length);
  } catch (e) { console.log('runo interactions: ' + e.message); }
  try {
    const g = JSON.parse(fs.readFileSync(path.join(DATA, 'gmb.json'), 'utf8')); DB.voc = DB.voc.filter(v => !String(v.id).startsWith('gmb-'));
    for (const l of g.locations) { const ok = l.reviews - l.low; if (ok > 0) DB.voc.push({ id: 'gmb-p-' + l.name.replace(/W+/g, '-'), tk: '', topic: 'Google reviews, ' + l.name + ': praise and good ratings', product: '', type: 'praise', count: ok, chg: 0, region: l.region, lang: 'en', srcs: { outlook: 0, zendesk: 0, runo: 0, gmb: ok } }); if (l.low) DB.voc.push({ id: 'gmb-o-' + l.name.replace(/W+/g, '-'), tk: '', topic: 'Google review, ' + l.name + ': ' + l.lowTopic, product: '', type: 'objection', count: l.low, chg: 0, region: l.region, lang: 'en', srcs: { outlook: 0, zendesk: 0, runo: 0, gmb: l.low } }); }
    saveDB();
  } catch (e) { console.log('gmb: ' + e.message); }
  try { await syncCompetitors(); } catch (e) { console.log('syncCompetitors: ' + e.message); }
  try { await syncChannels(); } catch (e) { console.log('syncChannels: ' + e.message); }
  if (LIB.ready()) try { await LIB.refresh(); DB.docs = DB.docs.filter(x => !String(x.id).startsWith('lib-')).concat(LIB.engineDocs()); saveDB(); } catch (e) { console.log('library: ' + e.message); }
  bootAt = Date.now(); return send(res, 200, DB); }
    if (M === 'GET' && p === '/connections') { const o = {}; for (const id of Object.keys(SEC)) o[id] = view(id); return send(res, 200, o); }
    let m;
    if ((m = p.match(/^\/connections\/(\w+)$/))) {
      const id = m[1], b = M === 'PUT' ? await readBody(req) : {};
      if (M === 'DELETE') { delete SEC[id]; saveSec(); return send(res, 200, { ok: true }); }
      if (M === 'PUT') {
        const s = SEC[id] = SEC[id] || {};
        if (b.removeSite) s.sites = (s.sites || []).filter(x => x.id !== b.removeSite);
        else {
          const f = b.fields || {};
          if (id === 'erpnext') { s.sites = s.sites || []; let x = b.site && s.sites.find(y => y.id === b.site); if (!x) { x = { id: crypto.randomBytes(3).toString('hex') }; s.sites.push(x); } for (const k of ['name', 'url', 'key', 'secret']) if (f[k]) x[k] = k === 'url' ? f[k].replace(/\/$/, '') : f[k]; }
          else for (const k in f) { if (SECRET_KEYS.has(k)) { if (f[k]) (s.secrets = s.secrets || {})[k] = f[k]; } else (s.vals = s.vals || {})[k] = f[k]; }
        }
        s.test = null; saveSec(); return send(res, 200, view(id));
      }
    }
    if (M === 'POST' && (m = p.match(/^\/connections\/(\w+)\/test$/))) { const r = await testConn(m[1]); (SEC[m[1]] = SEC[m[1]] || {}).test = { at: new Date().toISOString(), ok: r.ok, msg: r.message }; saveSec(); return send(res, 200, r); }
    if (M === 'PUT' && p === '/settings') { Object.assign(DB.settings, await readBody(req)); saveDB(); return send(res, 200, DB.settings); }
    if (M === 'GET' && p === '/reports') { if (['clicks', 'pos'].includes(q.metric)) { try { return send(res, 200, await gscSeries(q.metric, q.from, q.to, q.gran)); } catch (e) { console.log('reports ' + q.metric + ': ' + e.message); return send(res, 200, []); } } if (q.metric === 'rev') { try { return send(res, 200, await erpSalesSeries(q.from, q.to, q.gran)); } catch (e) { console.log('reports rev: ' + e.message); return send(res, 200, []); } } if (q.metric === 'pub') { try { await syncPosts(); await syncBlog(); await syncMetaAds(); } catch (e) { console.log('pub: ' + e.message); } const m = new Map(); DB.library.filter(x => x.published >= q.from && x.published <= q.to).forEach(x => { const k = bucket(x.published, q.gran); m.set(k, (m.get(k) || 0) + 1); }); return send(res, 200, [...m.entries()].sort().map(([t, v]) => ({ t, v }))); }
 if (q.metric === 'voc') { try { const m = new Map(), add = (d, n) => { if (d >= q.from && d <= q.to) { const k = bucket(d, q.gran); m.set(k, (m.get(k) || 0) + n); } }; await zdSeries('2000-01-01', '2999-01-01', 'day'); zdCache.dates.forEach(d => add(d, 1)); try { (await runoCalls()).list.filter(x => x.du > 0).forEach(x => add(x.d, 1)); } catch (e) { } return send(res, 200, [...m.entries()].sort().map(([t, v]) => ({ t, v }))); } catch (e) { console.log('reports voc: ' + e.message); return send(res, 200, []); } } if (q.metric === 'idx') { try { await LIB.records(); const added = LIB.engineDocs().map(d => { const t = Date.parse(d.added); return isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10); }).filter(Boolean).sort(), last = new Map(); let n = 0; for (let t = Date.parse(q.from + 'T00:00:00Z'), end = Date.parse(q.to + 'T00:00:00Z'); t <= end; t += 864e5) { const day = new Date(t).toISOString().slice(0, 10); while (n < added.length && added[n] <= day) n++; last.set(bucket(day, q.gran), n); } return send(res, 200, [...last.entries()].sort().map(([t, v]) => ({ t, v }))); } catch (e) { console.log('reports idx: ' + e.message); return send(res, 200, []); } } if (q.metric === 'leads') { try { return send(res, 200, await ga4Leads(q.from, q.to, q.gran)); } catch (e) { console.log('reports leads: ' + e.message); return send(res, 200, []); } } return send(res, 200, []); }
    if (M === 'GET' && p === '/changes') return send(res, 200, await changesFeed(q.from || '2000-01-01', q.to || '2999-01-01'));
    if (M === 'POST' && (m = p.match(/^\/connectors\/(\w+)\/([\w-]+)$/))) return send(res, 200, await connector(m[1], m[2], await readBody(req)));
    if (M === 'GET' && p === '/meta/summary') return send(res, 200, await metaSummary(+q.days || 30));
    if (M === 'GET' && p === '/erp/customers') return send(res, 200, await erpCustomers());
    if (M === 'GET' && p === '/customers') {
      const rows = await erpCustomers();
      return send(res, 200, `<!doctype html><meta charset=utf-8><title>Customers from ERP Next</title><style>body{font:14px Inter,Arial;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px 10px;text-align:left}td.n{text-align:right}</style><h2>Customers from ERP Next</h2><table><tr><th>Customer</th><th>Last purchase</th><th>Months ago</th><th>Last purchase amount</th><th>Total net value</th><th>Invoices</th></tr>${rows.map(c => `<tr><td>${esc(c.name || c.customer)}</td><td>${esc(c.lastDate || '-')}</td><td class=n>${c.monthsAgo ?? '-'}</td><td class=n>${c.lastAmount.toLocaleString()} ${esc(c.currency)}</td><td class=n>${c.total.toLocaleString()} ${esc(c.currency)}</td><td class=n>${c.invoices}</td></tr>`).join('')}</table>`, 'text/html; charset=utf-8');
    }
    if (M === 'GET' && p === '/oauth/google/start') {
      const id = val('google', 'clientId'); if (!id) return send(res, 400, 'Save the Google OAuth client ID and secret first.', 'text/plain');
      res.writeHead(302, { Location: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: id, redirect_uri: ORIGIN + '/oauth/google/callback', response_type: 'code', access_type: 'offline', prompt: 'consent', scope: 'https://www.googleapis.com/auth/webmasters.readonly https://www.googleapis.com/auth/analytics.readonly' }) }); return res.end();
    }
    if (M === 'GET' && p === '/oauth/google/callback') {
      const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: q.code || '', client_id: val('google', 'clientId'), client_secret: sec('google', 'clientSecret'), redirect_uri: ORIGIN + '/oauth/google/callback', grant_type: 'authorization_code' }) });
      const j = await r.json(); if (!r.ok || !j.refresh_token) return send(res, 400, 'Google sign-in failed: ' + esc(j.error_description || j.error || 'no refresh token'), 'text/plain');
      (SEC.google.secrets = SEC.google.secrets || {}).refreshToken = j.refresh_token; saveSec(); gTok = { t: '', exp: 0 };
      return send(res, 200, '<p style="font:16px Arial">Google is connected. You can close this tab and press Test.</p>', 'text/html; charset=utf-8');
    }
    if (M === 'GET' && p === '/voc/mentions') {
      const out = []; let rc = { list: [] }; try { rc = await runoCalls(); } catch (e) { } try { await syncVoc(); } catch (e) { } // each source on its own, so one failing does not empty the list
      rc.list.filter(x => x.du > 0).forEach(x => out.push({ d: x.d, src: 'Runo', region: x.rg, type: x.ty === 'incoming' ? 'Incoming call' : 'Outgoing call', topic: 'Answered call, ' + Math.round(x.du / 6) / 10 + ' min, by ' + (x.by || 'team') + ' (topic not available)' }));
      const c90 = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
      zdRecs.filter(r => r.d >= c90).forEach(r => { const c = zdClass[r.id] || {}, lab = (c.tk || (c.it && c.it[2])) ? (TKN_NAME[c.tk] || 'General') + ': ' + (c.it ? c.it[2] : 'enquiry') : 'Chat opened, no topic stated'; out.push({ d: r.d, src: 'Zendesk', region: 'Global', type: 'Website chat', topic: lab }); });
      try { const g = JSON.parse(fs.readFileSync(path.join(DATA, 'gmb.json'), 'utf8')); g.locations.forEach(l => { for (let i = 0; i < l.reviews; i++) out.push({ d: '', src: 'Google review', region: l.region, type: i < l.low ? 'Low rating' : (i < l.low + l.withText ? 'Review with text' : 'Rating only'), topic: l.name + (i < l.low ? ': ' + l.lowTopic : '') }); }); } catch (e) { }
      out.sort((a, b) => String(b.d).localeCompare(String(a.d))); return send(res, 200, out);
    }
    if (M === 'GET' && p === '/live/googleads') return send(res, 200, await googleAds(+q.days || 30));
    if (M === 'GET' && p === '/live/runo') return send(res, 200, await runoCalls());
    if (M === 'GET' && p === '/live/zendesk') { await zdSeries('2000-01-01', '2999-01-01', 'month'); const d = zdCache.dates, c30 = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), c60 = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10); const m = {}; d.forEach(x => { const k = x.slice(0, 7); m[k] = (m[k] || 0) + 1; }); return send(res, 200, { total: d.length, last30: d.filter(x => x >= c30).length, prev30: d.filter(x => x >= c60 && x < c30).length, byMonth: Object.entries(m).sort(), status: zdMeta.status, channel: zdMeta.channel }); }
    if (M === 'GET' && p === '/zendesk/summary') return send(res, 200, await zdSummary());
    if (M === 'GET' && p === '/oauth/zendesk/start') { if (!ZD_ID) return send(res, 400, 'Zendesk client is not in .env', 'text/plain'); res.writeHead(302, { Location: 'https://' + ZD_SUB + '.zendesk.com/oauth/authorizations/new?' + new URLSearchParams({ response_type: 'code', client_id: ZD_ID, redirect_uri: ORIGIN + '/oauth/zendesk/callback', scope: 'tickets:read' }) }); return res.end(); }
    if (M === 'GET' && p === '/oauth/zendesk/callback') {
      const r = await fetch('https://' + ZD_SUB + '.zendesk.com/oauth/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ grant_type: 'authorization_code', code: q.code || '', client_id: ZD_ID, client_secret: ZD_SECRET, redirect_uri: ORIGIN + '/oauth/zendesk/callback', scope: 'tickets:read' }) });
      const j = await r.json(); if (!r.ok || !j.access_token) return send(res, 400, 'Zendesk sign-in failed: ' + esc(j.error_description || j.error || r.status), 'text/plain');
      SEC.zendesk = SEC.zendesk || { vals: { sub: ZD_SUB } }; const S = SEC.zendesk.secrets = SEC.zendesk.secrets || {}; S.token = j.access_token; if (j.refresh_token) S.refreshToken = j.refresh_token; saveSec();
      return send(res, 200, '<p style="font:16px Arial">Zendesk is connected. You can close this tab.</p>', 'text/html; charset=utf-8');
    }
    if (M === 'GET' && /^\/oauth\/(meta|linkedin)\/start$/.test(p)) return send(res, 501, 'Sign-in for this service is not built into the backend yet.', 'text/plain');
    if ((m = p.match(/^\/(\w+)(?:\/(\w+))?$/)) && COLL.includes(m[1])) {
      const c = m[1], id = m[2];
      if (M === 'POST') { const b = await readBody(req); b.id = b.id || crypto.randomBytes(4).toString('hex'); DB[c].push(b); saveDB(); if (c === 'ideas') notifyCalendar(b); return send(res, 200, b); }
      if (M === 'PUT' && id) { const b = await readBody(req), i = DB[c].findIndex(x => x.id === id), was = i < 0 ? '' : DB[c][i].status; if (i < 0) DB[c].push(b); else DB[c][i] = b; saveDB(); if (c === 'ideas' && b.status !== was) notifyCalendar(b); return send(res, 200, b); }
      if (M === 'DELETE' && id) { DB[c] = DB[c].filter(x => x.id !== id); saveDB(); return send(res, 200, { ok: true }); }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) { send(res, e.status || 500, { error: e.message }); }
}).listen(PORT, '127.0.0.1', () => console.log('Content Engine running at ' + ORIGIN + '  (customers table: ' + ORIGIN + '/customers)'));
