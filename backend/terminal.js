'use strict';
/* Machine access to the whole Content Engine, for other systems (same idea as the TaskBoard terminal API):
     GET /api/terminal/health                   no key: is the engine up
     GET /api/terminal/content-engine           key: summary (what is held, which sources are connected)
     GET /api/terminal/content-engine/full      key: everything (collections, library, recommendations, Markets, live feeds)
   Key: "Authorization: Bearer <key>" or "X-API-Key: <key>". The terminal key lives in /etc/tritorc-content-engine-terminal.env
   (CE_TERMINAL_KEY=..., mode 640); keys made by an admin in the Markets tab also work. Read-only. Anything that looks like a
   secret, token or password is replaced with [hidden], and connection secrets are never read at all. */
const fs = require('fs'), crypto = require('crypto'), zlib = require('zlib');

module.exports = function (ctx) {
  const { send, getDB, COLL, GEO, RECS, LIB, origin } = ctx, DAY = 864e5, started = Date.now();
  const KEYFILE = process.env.CE_TERMINAL_KEY_FILE || '/etc/tritorc-content-engine-terminal.env';
  const SECTION_MS = 150000, SECTION_TTL = 10 * 60e3, SC = new Map();

  /* ---------- key ---------- */
  let kc = { at: 0, k: '' };
  function fileKey() {
    if (Date.now() - kc.at < 30000) return kc.k;
    let k = process.env.CE_TERMINAL_KEY || '';
    try { const m = /^\s*CE_TERMINAL_KEY\s*=\s*["']?([^\s"']+)/m.exec(fs.readFileSync(KEYFILE, 'utf8')); if (m) k = m[1]; } catch { }
    kc = { at: Date.now(), k }; return k;
  }
  const dg = s => crypto.createHash('sha256').update(String(s)).digest();
  const presented = req => { const m = /^Bearer\s+(\S+)$/i.exec(String(req.headers['authorization'] || '')); return String(m ? m[1] : (req.headers['x-api-key'] || '')).trim(); };
  function keyOk(req) {
    const k = presented(req); if (!k) return false;
    const f = fileKey(); if (f && f.length >= 24 && crypto.timingSafeEqual(dg(k), dg(f))) return true;
    return !!(ctx.uiKey && ctx.uiKey(req));
  }
  const fails = { n: 0, t: 0 };

  /* ---------- output helpers ---------- */
  /* a field is hidden when its NAME looks like a credential: secret, token, password, pass, pwd, webhook, anything ending in key (apiKey, brevoKey, serpKey), authorization, credential, private, shared */
  const HIDE = /(secret|token|passw|^pass$|pwd|webhook|authorization|credential|private|key$|^shared$)/i;
  function redact(v, d) {
    d = d || 0; if (d > 14) return v;
    if (Array.isArray(v)) return v.map(x => redact(x, d + 1));
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = HIDE.test(k) && v[k] != null && v[k] !== '' && typeof v[k] !== 'boolean' ? '[hidden]' : redact(v[k], d + 1); return o; }
    return v;
  }
  function clip(v, max, d) {
    d = d || 0; if (d > 14) return v;
    if (typeof v === 'string') return v.length > max ? v.slice(0, max) + '… [' + (v.length - max) + ' more characters; add text=1 to get all of it]' : v;
    if (Array.isArray(v)) return v.map(x => clip(x, max, d + 1));
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = clip(v[k], max, d + 1); return o; }
    return v;
  }
  function reply(req, res, code, body) {
    const s = JSON.stringify(body), h = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
    if (s.length > 2000 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) { const z = zlib.gzipSync(s); h['Content-Encoding'] = 'gzip'; h['Vary'] = 'Accept-Encoding'; res.writeHead(code, h); return res.end(z); }
    res.writeHead(code, h); res.end(s);
  }
  const iso = t => new Date(t).toISOString();
  const day = t => iso(t).slice(0, 10);
  const timeout = (pr, ms) => { let t; return Promise.race([pr, new Promise((_, rj) => { t = setTimeout(() => rj(new Error('timed out after ' + Math.round(ms / 1000) + ' s')), ms); })]).finally(() => clearTimeout(t)); };
  const msg = e => String((e && e.message) || e);

  /* ---------- what is held ---------- */
  const counts = () => { const DB = getDB(), o = {}; for (const c of COLL) o[c] = (DB[c] || []).length; return o; };
  const connections = () => (ctx.connections ? ctx.connections() : {});

  /* ---------- the sections of "full" ---------- */
  function sections(o) {
    const days = o.days, to = day(Date.now() - DAY), from = day(Date.now() - days * DAY);
    const f = (fn) => async () => fn();
    return {
      collections: f(() => { const DB = getDB(), out = {}; for (const c of COLL) out[c] = DB[c] || []; return out; }),
      settings: f(() => getDB().settings || {}),
      connections: f(() => connections()),
      library: f(async () => {
        if (!LIB.ready()) return { connected: false, note: 'The library database is not connected.', documents: [] };
        const recs = await LIB.records();
        return { connected: true, count: recs.length, documents: recs.map(d => ({ id: String(d._id), name: d.name, kind: d.kind, folder: d.folder, owner: d.owner, pages: d.pages || 0, added: d.added, status: d.status, topics: d.tks || '' })) };
      }),
      recommendations: f(async () => {
        const k = await RECS.knowledge(), competitors = await RECS.competitors();
        if (o.text) return { knowledge: k, competitors };
        /* "ours" and "craft" are the raw text of every library document (about 30 MB); the useful parts (segments, industries, angles, hooks, facts, keywords) are small */
        const { ours, craft, ...rest } = k, brief = x => Array.isArray(x) ? { entries: x.length } : (x && typeof x === 'object') ? { entries: Object.keys(x).length, keys: Object.keys(x).slice(0, 30) } : x;
        return { knowledge: { ...rest, ours: brief(ours), craft: brief(craft), note: 'The raw text of the library documents (ours = Tritorc documents, craft = reading material) is left out; add text=1 to include it.' }, competitors };
      }),
      markets: f(async () => { const r = await GEO.apiMarkets({ days: String(days), compact: o.marketsFull ? '' : '1', fresh: o.fresh ? '1' : '' }); if (r.status !== 200) throw new Error(r.body.error || 'status ' + r.status); return r.body; }),
      calls: f(async () => { const r = await ctx.runoCalls(); const { list, ...rest } = r; return o.text ? r : { ...rest, note: 'Per-call rows left out; add text=1 to include them.' }; }),
      zendesk: f(() => ctx.zdSummary()),
      googleAds: f(() => ctx.googleAds(days)),
      meta: f(() => ctx.metaSummary(days)),
      erpCustomers: f(() => ctx.erpCustomers()),
      changes: f(() => ctx.changesFeed(from, to)),
    };
  }

  async function route(req, res, p, M, q) {
    if (M !== 'GET') return reply(req, res, 405, { error: 'Use GET.' }), true;
    if (p === '/api/terminal/health') return reply(req, res, 200, { ok: true, service: 'content-engine', time: iso(Date.now()), uptimeSeconds: Math.round((Date.now() - started) / 1000), collections: COLL.length }), true;
    const full = p === '/api/terminal/content-engine/full', sum = p === '/api/terminal/content-engine' || p === '/api/terminal/content-engine/';
    if (!full && !sum) return reply(req, res, 404, { error: 'Unknown address. Use /api/terminal/health, /api/terminal/content-engine or /api/terminal/content-engine/full.' }), true;
    if (fails.n >= 20 && Date.now() - fails.t < 600000) return reply(req, res, 429, { error: 'Too many wrong keys. Try again in 10 minutes.' }), true;
    if (!keyOk(req)) { fails.n = (Date.now() - fails.t < 600000 ? fails.n : 0) + 1; fails.t = Date.now(); return reply(req, res, 401, { error: 'A valid key is required. Send it as "Authorization: Bearer <key>" or "X-API-Key: <key>".' }), true; }
    fails.n = 0;
    const base = origin.replace(/\/$/, ''), urls = { health: base + '/api/terminal/health', summary: base + '/api/terminal/content-engine', full: base + '/api/terminal/content-engine/full' };
    if (sum) return reply(req, res, 200, { service: 'content-engine', generatedAt: iso(Date.now()), urls, collections: counts(), connections: connections(), sections: Object.keys(sections({ days: 90 })), options: 'On /full: sections=a,b (pick sections), days=7..400 (default 90), markets=full, text=1 (no shortening), fresh=1 (re-read sources).' }), true;
    const days = Math.round(+q.days || 90); if (!(days >= 7 && days <= 400)) return reply(req, res, 400, { error: 'days must be between 7 and 400.' }), true;
    const o = { days, text: /^(1|true|yes)$/i.test(String(q.text || '')), fresh: /^(1|true|yes)$/i.test(String(q.fresh || '')), marketsFull: String(q.markets || '') === 'full' };
    const all = sections(o), want = q.sections ? String(q.sections).split(',').map(s => s.trim()).filter(Boolean) : Object.keys(all), bad = want.filter(s => !all[s]);
    if (bad.length) return reply(req, res, 400, { error: 'Unknown section: ' + bad.join(', ') + '. Choose from ' + Object.keys(all).join(', ') + '.' }), true;
    const t0 = Date.now(), out = {};
    /* a section that worked is kept for 10 minutes, so pinging the API again and again does not re-read every source each time; one that failed is tried again on the next ping. fresh=1 skips this. */
    await Promise.all(want.map(async name => {
      const t = Date.now(), ck = [name, o.days, o.text ? 't' : '', o.marketsFull ? 'm' : ''].join('|'), hit = SC.get(ck);
      if (!o.fresh && hit && t - hit.at < SECTION_TTL) { out[name] = { ok: true, ms: 0, cached: true, ageSeconds: Math.round((t - hit.at) / 1000), data: hit.d }; return; }
      try { let d = await timeout(all[name](), SECTION_MS); d = redact(d); if (!o.text && name !== 'markets') d = clip(d, 1500); out[name] = { ok: true, ms: Date.now() - t, data: d }; SC.set(ck, { at: Date.now(), d }); if (SC.size > 40) SC.delete(SC.keys().next().value); } catch (e) { out[name] = { ok: false, ms: Date.now() - t, error: msg(e) }; }
    }));
    reply(req, res, 200, { service: 'content-engine', generatedAt: iso(Date.now()), tookMs: Date.now() - t0, period: { days, from: day(Date.now() - days * DAY), to: day(Date.now() - DAY) }, shortened: !o.text, sections: Object.fromEntries(want.map(n => [n, out[n]])) });
    return true;
  }

  return { route, keyOk };
};
