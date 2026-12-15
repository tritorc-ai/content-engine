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

/* Search Console -> Search & trends tab and Recommendations (queries, pages, quick-win ideas) */
const TKMAP = [[/torque/i, 'torque-wrench'], [/tension/i, 'bolt-tensioner'], [/expander/i, 'tube-expander'], [/boring/i, 'line-boring'], [/flange/i, 'flange'], [/hot.?tap/i, 'hot-tap'], [/calibrat/i, 'calibration'], [/cutting|bevel/i, 'pipe-cutting'], [/heat/i, 'bolt-heating'], [/wind|turbine/i, 'wind-bolting']];
const tkOf = t => { const m = TKMAP.find(([r]) => r.test(t)); return m ? m[1] : ''; };
let searchAt = 0;
async function gscRows(dim, a, b, limit) {
  const site = val('google', 'gscSite') || 'https://tritorc.com/', tok = await googleToken();
  const r = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(site)}/searchAnalytics/query`, { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ startDate: a, endDate: b, dimensions: [dim], rowLimit: limit }) });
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
async function runoGet(p) { const r = await fetch('https://api.runo.in/v1' + p, { headers: { 'Auth-Key': sec('runo', 'key') || '' } }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Runo answered ' + r.status); return j; }
async function runoCalls() {
  if (runoCache.v && Date.now() - runoCache.at < 600000) return runoCache.v;
  const days = []; for (let n = 1; n <= 30; n++) days.push(new Date(Date.now() - n * 864e5).toISOString().slice(0, 10));
  const all = [], byDay = {};
  for (let i = 0; i < days.length; i += 5) await Promise.all(days.slice(i, i + 5).map(async d => { for (let pg = 1; pg <= 20; pg++) { const j = await runoGet('/call/logs?pageNo=' + pg + '&date=' + d), rows = (j.data && j.data.data) || []; rows.forEach(x => all.push({ d, du: +x.duration || 0, ty: x.type, by: x.calledBy, rg: regionOf(x.phoneNumber) })); if (rows.length < 100) break; } }));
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
