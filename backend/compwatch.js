'use strict';
/* Competitor watch: reads competitor blogs and sitemaps directly, and social posts / backlinks through Octoparse tasks. Keeps a small history so "new this week" is real. */
module.exports = function (ctx) {
  const { rd, wr } = ctx;
  const UA = 'Mozilla/5.0 ContentEngine';
  const DEF = { octoparse: { apiKey: '', username: '', password: '' }, backlinkTasks: '', brandQuery: '"Tritorc" OR "tritorc.com"', serpKey: '', competitors: [
    { id: 'c1', name: 'TORCSTARK', website: 'https://torcstark.com', feed: 'https://torcstark.com/blog/feed', linkedin: '', instagram: '', tasks: '' },
    { id: 'c2', name: 'HYTORC', website: 'https://hytorc.com', feed: '', linkedin: '', instagram: '', tasks: '' },
    { id: 'c3', name: 'Torquemaster', website: 'https://torquemaster.in', feed: '', linkedin: '', instagram: '', tasks: '' },
    { id: 'c4', name: 'Tubecleaner', website: 'https://tubecleaner.co.in', feed: '', linkedin: '', instagram: '', tasks: '' },
    { id: 'c5', name: 'HYTORC MENA', website: '', feed: '', linkedin: '', instagram: '', tasks: '' },
    { id: 'c6', name: 'RAD Torque Systems', website: '', feed: '', linkedin: '', instagram: '', tasks: '' },
    { id: 'c7', name: 'TorcUP', website: '', feed: '', linkedin: '', instagram: '', tasks: '' },
    { id: 'c8', name: 'TorsionX', website: '', feed: '', linkedin: '', instagram: '', tasks: '' }] };
  let CFG = Object.assign({}, DEF, rd('compwatch-config.json', {})); CFG.octoparse = Object.assign({}, DEF.octoparse, CFG.octoparse || {});
  let ST = rd('compwatch.json', { scanAt: '', comps: {}, backlinks: {}, errors: [] });
  const saveCfg = () => wr('compwatch-config.json', CFG), saveSt = () => wr('compwatch.json', ST);
  const today = () => new Date().toISOString().slice(0, 10);
  const dec = s => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]+>/g, ' ').replace(/&#8211;|&ndash;/g, '-').replace(/&#8217;|&#8216;|&rsquo;|&lsquo;/g, "'").replace(/&#8220;|&#8221;|&ldquo;|&rdquo;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
  const base = u => String(u || '').trim().replace(/\/+$/, '');
  async function getText(u, opt, tried) { try { return await getText1(u, opt); } catch (e) { if (!tried && /fetch failed|timeout|aborted/i.test(e.message)) { await new Promise(r => setTimeout(r, 1500)); return getText(u, opt, true); } throw e; } }
  async function getText1(u, opt) { const r = await fetch(u, Object.assign({ headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow', signal: AbortSignal.timeout(20000) }, opt || {})); if (!r.ok) throw new Error(u.replace(/^https?:\/\//, '').slice(0, 40) + ' answered ' + r.status); return r.text(); }
  const dateOf = s => { const t = Date.parse(String(s || '').trim()); return isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10); };

  /* ---- website: blog feed and sitemap ---- */
  function parseFeed(x) {
    const out = [], blocks = x.match(/<(item|entry)[\s>][\s\S]*?<\/\1>/g) || [];
    for (const b of blocks) {
      const t = /<title[^>]*>([\s\S]*?)<\/title>/.exec(b), l = /<link[^>]*href="([^"]+)"/.exec(b) || /<link[^>]*>([\s\S]*?)<\/link>/.exec(b), d = /<(?:pubDate|published|updated|dc:date)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated|dc:date)>/.exec(b);
      if (t) out.push({ title: dec(t[1]).slice(0, 160), url: l ? dec(l[1]) : '', date: d ? dateOf(dec(d[1])) : '' });
    }
    return out;
  }
  function parseSitemap(x) { const out = []; for (const m of x.matchAll(/<(url|sitemap)>([\s\S]*?)<\/\1>/g)) { const l = /<loc>([\s\S]*?)<\/loc>/.exec(m[2]), d = /<lastmod>([\s\S]*?)<\/lastmod>/.exec(m[2]); if (l) out.push({ kind: m[1], url: dec(l[1]), lastmod: d ? dateOf(dec(d[1])) : '' }); } return out; }
  const why403 = m => /answered 40[13]/.test(m) ? 'the site blocks automated reading (' + (/403/.test(m) ? '403' : '401') + ')' : /answered 404/.test(m) ? 'not found' : /fetch failed|timeout|aborted/i.test(m) ? 'the site did not answer (it may block automated reading)' : m.slice(0, 60);
  /* official social accounts: typed in the panel, or read from the competitor's own home page */
  const BADIG = /^(p|reel|reels|explore|accounts|stories|tv|popular|about|legal|directory)$/i;
  /* the links typed for each competitor are the only social sources that are read: account names are taken from these links, never guessed */
  const pickH = (v, rx, bad) => { v = String(v || '').trim(); if (!v) return ''; const m = rx.exec(v); let s = m ? m[1] : (/^https?:|\//i.test(v) ? '' : v.replace(/^@/, '')); try { s = decodeURIComponent(s); } catch (e) { } s = s.replace(/\/+$/, ''); return s && !(bad && bad.test(s)) ? s : ''; };
  const pin = c => ({ linkedin: pickH(c.linkedin, /linkedin\.com\/(?:company|showcase|school)\/([^\/?#\s]+)/i), instagram: pickH(c.instagram, /instagram\.com\/([^\/?#\s]+)/i, BADIG), youtube: String(c.youtube || '').trim() });
  const pinUrls = c => { const p = pin(c); return { linkedin: p.linkedin ? 'https://www.linkedin.com/company/' + p.linkedin : '', instagram: p.instagram ? 'https://www.instagram.com/' + p.instagram + '/' : '', youtube: p.youtube ? (/^https?:/i.test(p.youtube) ? p.youtube : 'https://www.youtube.com/' + (/^UC[\w-]{22}$/.test(p.youtube) ? 'channel/' : '') + p.youtube.replace(/^\//, '')) : '' }; };
  function discover(c, rec, html) {
    const acc = Object.assign({}, rec.acc || {}), li = /linkedin\.com\/(?:company|showcase)\/([^\/?#"'\s<>]+)/i, ig = /instagram\.com\/([^\/?#"'\s<>]+)/i;
    const fromCfg = [['linkedin', c.linkedin, li], ['instagram', c.instagram, ig]]; for (const [k, v, rx] of fromCfg) { const m = rx.exec(v || ''); if (m && !BADIG.test(m[1])) acc[k] = decodeURIComponent(m[1]).replace(/\/$/, ''); }
    if (!acc.linkedin) { const m = li.exec(html || ''); if (m) acc.linkedin = m[1]; }
    if (!acc.instagram) { for (const m of String(html || '').matchAll(new RegExp(ig.source, 'gi'))) if (!BADIG.test(m[1]) && !/\.(png|jpg|svg|js|css)$/i.test(m[1])) { acc.instagram = m[1]; break; } }
    if (!acc.youtube) { const m = /youtube\.com\/(channel\/UC[\w-]{22}|@[\w.-]+)/i.exec(html || ''); if (m) acc.youtube = m[1].replace(/^channel\//, ''); }
    rec.acc = acc;
  }
  async function scanSite(c, rec) {
    const errs = [], why = []; let u0; try { u0 = new URL(/^https?:/.test(c.website || '') ? c.website : 'https://' + (c.website || c.feed || '').replace(/^\/+/, '')); } catch (e) { return errs; }
    if (!c.website && !c.feed) { discover(c, rec, ''); return errs; }
    const origin = u0.origin, prefix = u0.pathname.replace(/\/+$/, ''), site = origin + prefix;
    // 1. blog feed: given, found on the home page, or common addresses
    const feeds = [c.feed]; let home = ''; try { home = await getText(site); } catch (e) { why.push(why403(e.message)); }
    discover(c, rec, prefix ? '' : home);
    for (const m of home.matchAll(/<link[^>]+type="application\/(?:rss|atom)\+xml"[^>]*>/gi)) { const h = /href="([^"]+)"/.exec(m[0]); if (h && !/comments/i.test(h[1])) feeds.push(new URL(h[1], site + '/').href); }
    feeds.push(site + '/feed', site + '/blog/feed', site + '/feed.xml', site + '/rss', origin + '/feed', origin + '/blog-feed.xml');
    for (const f of [...new Set(feeds.filter(Boolean))]) { try { const x = await getText(f); if (/<(item|entry)[\s>]/.test(x)) { rec.posts = parseFeed(x).slice(0, 40); rec.feedUrl = f; break; } } catch (e) { } }
    // 2. sitemap: from robots.txt, or the usual addresses; for a section of a bigger site (for example /hytorc-middle-east) only that section's pages count
    const maps = []; try { for (const m of (await getText(origin + '/robots.txt')).matchAll(/^sitemap:\s*(\S+)/gim)) if (!/news-sitemap/i.test(m[1]) && maps.length < 3) maps.push(m[1]); } catch (e) { }
    maps.push(origin + '/sitemap.xml', origin + '/sitemap_index.xml'); let urls = [], gotMap = false;
    for (const mp of [...new Set(maps)]) {
      try { const list = parseSitemap(await getText(mp)); if (!list.length) continue; gotMap = true; urls.push(...list.filter(x => x.kind === 'url')); for (const k of list.filter(x => x.kind === 'sitemap').slice(0, 6)) { try { urls.push(...parseSitemap(await getText(k.url)).filter(x => x.kind === 'url')); } catch (e) { } } break; } catch (e) { if (!why.length) why.push(why403(e.message)); }
    }
    if (prefix) urls = urls.filter(x => { try { return new URL(x.url).pathname.startsWith(prefix); } catch (e) { return false; } });
    if (urls.length) {
      const first = !rec.urls || !Object.keys(rec.urls).length, next = {};
      urls.slice(0, 5000).forEach(u => { const old = (rec.urls || {})[u.url]; next[u.url] = { first: old ? old.first : (first ? null : today()), lastmod: u.lastmod || (old && old.lastmod) || '' }; });
      rec.urls = next; rec.baseline = rec.baseline || (first ? today() : '');
    } else if (gotMap && prefix) why.push('its sitemap has no pages under ' + prefix);
    else if (!gotMap && !why.length) why.push('no sitemap found');
    const notes = []; if (!(rec.posts || []).length) notes.push(why.length ? why[0] : 'no blog feed found'); else if (!urls.length && why.length) notes.push('pages: ' + why[0]);
    rec.why = (!(rec.posts || []).length || !urls.length) ? (why[0] || (!(rec.posts || []).length ? 'no blog feed found' : '')) : '';
    if (why.length && !(rec.posts || []).length && !urls.length) errs.push(c.name + ': ' + why[0]);
    rec.scanned = today(); rec.siteKey = site;
    return errs;
  }

  /* ---- Octoparse ---- */
  let tok = { v: '', exp: 0 };
  async function opToken() {
    if (tok.v && Date.now() < tok.exp) return tok.v;
    const o = CFG.octoparse; if (!o.username || !o.password) throw new Error('Octoparse username and password are not set');
    const r = await fetch('https://openapi.octoparse.com/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: o.username, password: o.password, grant_type: 'password' }), signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({})), t = j.access_token || (j.data && j.data.access_token);
    if (!r.ok || !t) throw new Error('Octoparse sign-in failed' + ((j.error_description || j.message || (j.error && (j.error.message || j.error))) ? ': ' + (j.error_description || j.message || (j.error.message || j.error)) : ' (' + r.status + ')'));
    tok = { v: t, exp: Date.now() + 3000 * 1000 }; return t;
  }
  async function opHead() { const k = CFG.octoparse.apiKey; if (k) return { 'x-api-key': k }; return { Authorization: 'Bearer ' + await opToken() }; }
  async function opRows(taskId) {
    const hd = await opHead(), all = []; let off = 0;
    for (let i = 0; i < 5; i++) {
      const r = await fetch('https://openapi.octoparse.com/data/all?taskId=' + encodeURIComponent(taskId) + '&offset=' + off + '&size=1000', { headers: hd, signal: AbortSignal.timeout(30000) });
      const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Octoparse task ' + taskId + ': ' + (j.message || (j.error && (j.error.message || j.error)) || (j.data && j.data.message) || r.status) + (r.status === 403 || r.status === 401 ? ' (the Octoparse plan may not include API data access: Standard or higher is needed)' : ''));
      const d = j.data || j, rows = d.dataList || d.rows || (Array.isArray(d.data) ? d.data : []); all.push(...rows); if (rows.length < 1000) break; off += rows.length;
    }
    return all;
  }
  const num = v => { if (v == null) return 0; const s = String(v).replace(/,/g, '').trim(), m = /^([\d.]+)\s*([kKmM]?)/.exec(s); if (!m) return 0; return Math.round(parseFloat(m[1]) * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1)); };
  const rel = (s, now) => { const t = String(s).trim().toLowerCase(); let m = /^(\d+)\s*(mo|w|d|h|y)\b/.exec(t), n, u; if (m) { n = +m[1]; u = m[2]; } else { m = /^(\d+)\s*(month|week|day|hour|year)s?\s+ago/.exec(t); if (!m) return ''; n = +m[1]; u = { month: 'mo', week: 'w', day: 'd', hour: 'h', year: 'y' }[m[2]]; } const days = { mo: 30, w: 7, d: 1, h: 0, y: 365 }[u]; return new Date(now - n * days * 864e5).toISOString().slice(0, 10); };
  function normRow(row, now) {
    const keys = Object.keys(row), pick = (...rx) => { for (const r of rx) { const k = keys.find(k => r.test(k) && row[k] != null && String(row[k]).trim() !== ''); if (k) return row[k]; } return ''; };
    const text = String(pick(/caption|post.?text|content|message|description/i, /text/i, /title|headline/i)).replace(/\s+/g, ' ').trim(), rawDate = String(pick(/date|time|posted|publish|created|ago/i));
    return { text: text.slice(0, 400), date: dateOf(rawDate) || rel(rawDate, now) || '', likes: num(pick(/like|reaction/i)), comments: num(pick(/comment/i)), shares: num(pick(/share|repost|retweet/i)), views: num(pick(/view|play/i)), url: String(pick(/post.?(url|link)/i, /(url|link|href)/i)), from: String(pick(/source.?(url|domain|page)|referring|from.?(url|domain)|backlink/i)), anchor: String(pick(/anchor/i)) };
  }
  const parseTasks = s => String(s || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean).map(x => { const m = /^([a-z]+)\s*[:=]\s*(\S+)$/i.exec(x); return m ? { ch: m[1].toLowerCase(), id: m[2] } : { ch: 'social', id: x }; });
  const hash = s => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return String(h); };

  async function scanSocial(c, rec, errs) {
    const tasks = parseTasks(c.tasks); if (!tasks.length) return;
    rec.social = rec.social || {}; const now = Date.now();
    for (const t of tasks) {
      try {
        const rows = await opRows(t.id); rec.social[t.ch] = rec.social[t.ch] || {}; const store = rec.social[t.ch], first = !Object.keys(store).length;
        rows.forEach(r => { const n = normRow(r, now), key = n.url || hash(n.text); if (!n.text && !n.url) return; const old = store[key]; store[key] = Object.assign({}, n, { seen: old ? old.seen : (first ? null : today()), date: n.date || (old && old.date) || '' }); });
        const keep = Object.entries(store).sort((a, b) => String(b[1].date || b[1].seen || '').localeCompare(String(a[1].date || a[1].seen || ''))).slice(0, 200); rec.social[t.ch] = Object.fromEntries(keep);
      } catch (e) { errs.push(c.name + ' ' + t.ch + ': ' + e.message); }
    }
  }
  async function scanBacklinks(errs) {
    const tasks = parseTasks(CFG.backlinkTasks); ST.backlinks = ST.backlinks || {};
    for (const t of tasks) {
      try {
        const rows = await opRows(t.id), first = !Object.keys(ST.backlinks).length;
        rows.forEach(r => { const n = normRow(r, Date.now()), from = n.from || n.url; if (!from) return; const key = from + '|' + n.anchor; if (!ST.backlinks[key]) ST.backlinks[key] = { from: from.slice(0, 200), anchor: n.anchor.slice(0, 80), first: first ? null : today() }; });
      } catch (e) { errs.push('Backlinks ' + t.id + ': ' + e.message); }
    }
  }

  /* ---- free sources: Google News, YouTube ---- */
  const newsUrl = q => 'https://news.google.com/rss/search?q=' + encodeURIComponent(q + ' when:30d') + '&hl=en-IN&gl=IN&ceid=IN:en';
  const srcOf = t => { const m = /\s-\s([^-]{2,60})$/.exec(t); return m ? m[1].trim() : ''; };
  async function newsItems(q) {
    const out = [], seen = new Set(), add = i => { const k = i.title.toLowerCase().slice(0, 60); if (i.title && !seen.has(k)) { seen.add(k); out.push(i); } };
    try { parseFeed(await getText(newsUrl(q))).forEach(p => add({ title: p.title.replace(/\s-\s[^-]{2,60}$/, ''), source: srcOf(p.title), url: p.url, date: p.date })); } catch (e) { }
    try { const x = await getText('https://www.bing.com/news/search?q=' + encodeURIComponent(q.replace(/\s+OR\s+/g, ' ').replace(/"/g, '')) + '&format=rss&setmkt=en-IN'); for (const b of (x.match(/<item>[\s\S]*?<\/item>/g) || [])) { const t = /<title>([\s\S]*?)<\/title>/.exec(b), l = /<link>([\s\S]*?)<\/link>/.exec(b), d = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(b), s = /<News:Source>([\s\S]*?)<\/News:Source>/.exec(b); if (t && l) add({ title: dec(t[1]), source: s ? dec(s[1]) : '', url: dec(l[1]), date: d ? dateOf(dec(d[1])) : '' }); } } catch (e) { }
    return out.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }
  async function scanNews(c, rec, errs) {
    if (c.news === false) return; const q = (c.query && c.query.trim()) || ('"' + c.name + '"');
    try {
      const w = c.name.toLowerCase().split(/\s+/), nm = w.length > 1 && w[0].length < 5 ? w.slice(0, 2).join(' ') : w[0], items = (await newsItems(q)).filter(i => (c.query && c.query.trim()) || (i.title + ' ' + i.source).toLowerCase().includes(nm)); rec.social = rec.social || {}; const store = rec.social.news = rec.social.news || {}, first = !Object.keys(store).length;
      items.slice(0, 40).forEach(i => { const old = store[i.url]; store[i.url] = { text: i.title + (i.source ? ' (' + i.source + ')' : ''), date: i.date, url: i.url, likes: 0, comments: 0, shares: 0, views: 0, seen: old ? old.seen : (first ? null : today()) }; });
      rec.social.news = Object.fromEntries(Object.entries(store).sort((a, b) => String(b[1].date).localeCompare(String(a[1].date))).slice(0, 100));
    } catch (e) { errs.push(c.name + ' news: ' + e.message); }
  }
  async function ytId(v, rec) {
    v = String(v || '').trim(); if (!v) return ''; if (rec.ytId && rec.ytFor === v) return rec.ytId; if (rec.ytFor && rec.ytFor !== v && rec.social) delete rec.social.youtube; /* the channel link was changed: drop videos read from the old one */
    let m = /(UC[\w-]{22})/.exec(v); if (!m) { const u = /^https?:/.test(v) ? v : 'https://www.youtube.com/' + v.replace(/^\//, ''); const h = await getText(u); m = /"channelId":"(UC[\w-]{22})"/.exec(h) || /channel_id=(UC[\w-]{22})/.exec(h) || /youtube\.com\/channel\/(UC[\w-]{22})/.exec(h); }
    if (!m) throw new Error('could not find the channel ID in ' + v.slice(0, 50)); rec.ytId = m[1]; rec.ytFor = v; return m[1];
  }
  async function scanYoutube(c, rec, errs) {
    const yt = String(c.youtube || '').trim(); if (!yt) return;
    try {
      const id = await ytId(yt, rec), x = await getText('https://www.youtube.com/feeds/videos.xml?channel_id=' + id); rec.social = rec.social || {}; const store = rec.social.youtube = rec.social.youtube || {}, first = !Object.keys(store).length;
      for (const b of (x.match(/<entry>[\s\S]*?<\/entry>/g) || []).slice(0, 30)) {
        const t = /<title>([\s\S]*?)<\/title>/.exec(b), l = /<link[^>]*href="([^"]+)"/.exec(b), d = /<published>([\s\S]*?)<\/published>/.exec(b), v = /<media:statistics[^>]*views="(\d+)"/.exec(b), lk = /<media:starRating[^>]*count="(\d+)"/.exec(b); if (!t || !l) continue;
        const old = store[l[1]]; store[l[1]] = { text: dec(t[1]).slice(0, 200), date: d ? dateOf(d[1]) : '', url: l[1], likes: lk ? +lk[1] : 0, comments: 0, shares: 0, views: v ? +v[1] : 0, seen: old ? old.seen : (first ? null : today()) };
      }
    } catch (e) { errs.push(c.name + ' youtube: ' + e.message); }
  }
  async function scanBrand(errs) {
    const q = String(CFG.brandQuery || '').trim(); if (!q) return;
    try { const items = [].concat(...await Promise.all(q.split(/\s+OR\s+/).map(s => newsItems(s.replace(/"/g, ''))))).filter(i => /tritorc/i.test(i.title + ' ' + i.source + ' ' + i.url)), store = ST.mentions = ST.mentions || {}, first = !Object.keys(store).length; items.slice(0, 50).forEach(i => { const old = store[i.url]; store[i.url] = { title: i.title, source: i.source, date: i.date, first: old ? old.first : (first ? null : today()) }; }); ST.mentions = Object.fromEntries(Object.entries(store).sort((a, b) => String(b[1].date).localeCompare(String(a[1].date))).slice(0, 200)); } catch (e) { errs.push('Tritorc mentions: ' + e.message); }
  }

  /* ---- SerpAPI: LinkedIn / Instagram posts indexed by Google, Google News, mentions of Tritorc, regional rankings (about 30 searches a week) ---- */
  const REGIONS = [{ region: 'GCC', q: 'hydraulic torque wrench supplier UAE Saudi Arabia', gl: 'ae' }, { region: 'India', q: 'hydraulic torque wrench supplier India', gl: 'in' }, { region: 'Africa', q: 'hydraulic torque wrench supplier South Africa Nigeria', gl: 'za' }];
  const yday = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } };
  async function serp(params) {
    const u = new URL('https://serpapi.com/search.json'); Object.entries(Object.assign({ api_key: CFG.serpKey, hl: 'en' }, params)).forEach(([k, v]) => u.searchParams.set(k, v));
    const r = await fetch(u, { signal: AbortSignal.timeout(40000) }), j = await r.json().catch(() => ({}));
    if (j.error && /hasn't returned any results|no results/i.test(j.error)) return {};
    if (!r.ok || j.error) throw new Error('SerpAPI: ' + String(j.error || r.status).slice(0, 100)); return j;
  }
  const serpDate = s => { s = String(s || '').trim(); if (!s) return ''; const m = /^(\d\d)\/(\d\d)\/(\d{4})/.exec(s); if (m) return m[3] + '-' + m[1] + '-' + m[2]; return rel(s, Date.now()) || dateOf(s) || ''; };
  const MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const textDate = s => { const m = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? (\d{1,2}),? (20\d\d)\b/i.exec(s || ''); return m ? m[3] + '-' + String(MON[m[1].toLowerCase()]).padStart(2, '0') + '-' + String(+m[2]).padStart(2, '0') : ''; };
  const nameKey = c => { const w = c.name.toLowerCase().split(/\s+/); return w.length > 1 && w[0].length < 5 ? w.slice(0, 2).join(' ') : w[0]; };
  async function pool(jobs, n) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) { const j = jobs[i++]; await j(); } })); }
  const sq = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const OK_TOPIC = /wrench|bolt|hydraulic|pneumatic|flange|tensioner|fastener|gearbox|\bpump|torque|tooling|\btools?\b|pipeline|refiner|offshore|mining|shutdown|turnaround|heat exchanger|tube clean|condenser|chiller|boiler|wind|rail|oil|gas|plant|maintenance|industrial|engineer/i, BAD_TOPIC = /garage|washing machine|coin|jewel|tablet|toilet|spring system|counterbalance|residential/i;
  function acceptSocial(c, rec, ch, text, link) { // only posts that belong to the account in the link saved for this competitor
    const P = pin(c)[ch]; if (!P) return false;
    if (ch === 'linkedin') { const slug = sq((/linkedin\.com\/posts\/([^_\/?#]+)/.exec(link) || [])[1]); return !!slug && slug === sq(P); }
    const seg = ((/instagram\.com\/([^\/?#]+)\//i.exec(link) || [])[1] || '').toLowerCase(); if (seg && !BADIG.test(seg)) return seg === P.toLowerCase();
    const h = P.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); return new RegExp('\\b(?:photo|video|reel|post|carousel)s?\\s+by\\s+' + h + '(?![\\w.])|(?:^|[^\\w.@])' + h + '(?:.s profile picture|\\s+on\\s+instagram)|\\(@' + h + '\\)', 'i').test(String(text)); // post links do not show the account, but Google's snippet says "Photo by <account> on <date>"; a tag or mention by someone else does not count
  }
  function refilterSocial() { const has = (c, ch) => parseTasks(c.tasks).some(t => t.ch === ch); for (const c of CFG.competitors) { const rec = ST.comps[c.id]; if (!rec || !rec.social) continue; for (const ch of ['linkedin', 'instagram']) { const st = rec.social[ch]; if (!st || has(c, ch)) continue; for (const [k, it] of Object.entries(st)) if (!acceptSocial(c, rec, ch, it.text, it.url)) delete st[k]; } if (rec.social.youtube && !String(c.youtube || '').trim() && !has(c, 'youtube')) delete rec.social.youtube; } }
  const SERP_MAX = 10; // hard cap of searches per run
  async function scanSerp(errs) {
    if (!CFG.serpKey) return; const jobs = [], count = { n: 0 };
    const put = (rec, ch, it) => { rec.social = rec.social || {}; const st = rec.social[ch] = rec.social[ch] || {}; const old = st[it.url]; st[it.url] = Object.assign({ likes: 0, comments: 0, shares: 0, views: 0 }, it, { seen: old ? old.seen : yday() }); rec.social[ch] = Object.fromEntries(Object.entries(st).sort((a, b) => String(b[1].date).localeCompare(String(a[1].date))).slice(0, 120)); };
    const take = () => { if (count.n >= SERP_MAX) return false; count.n++; return true; };
    // 1 search per competitor, on ONE channel per run (LinkedIn one run, Instagram the next); the other channel keeps its stored posts
    const reserve = 2; let chan = (ST.serpRun || 0) % 2 === 0 ? 'linkedin' : 'instagram'; if (!CFG.competitors.some(c => pin(c)[chan])) chan = chan === 'linkedin' ? 'instagram' : 'linkedin'; // keep one search for mentions of Tritorc and one for a region
    for (const c of CFG.competitors.filter(c => pin(c)[chan]).slice(0, SERP_MAX - reserve)) {
      const rec = ST.comps[c.id] = ST.comps[c.id] || { posts: [], urls: {}, social: {} }, acc = rec.acc || {};
      const handle = pin(c)[chan], q = chan === 'linkedin' ? 'site:linkedin.com/posts inurl:' + handle : 'site:instagram.com "' + handle + '"';
      jobs.push(async () => { try { if (!take()) return; const j = await serp({ engine: 'google', q, tbs: 'qdr:w', num: 10 });
        (j.organic_results || []).forEach(x => { const text = ((x.title || '') + (x.snippet ? ' - ' + x.snippet : '')).replace(/\s+/g, ' '), link = x.link || ''; if (!link || !acceptSocial(c, rec, chan, text, link)) return; const dt = serpDate(x.date) || textDate(text); put(rec, chan, { text: text.slice(0, 300), date: dt || yday(), approx: !dt, url: link }); }); } catch (e) { errs.push(c.name + ' ' + chan + ' (SerpAPI): ' + e.message); } });
    }
    jobs.push(async () => { try { if (!take()) return; const j = await serp({ engine: 'google', q: '"tritorc.com" -site:tritorc.com', tbs: 'qdr:m', num: 20 }); const st = ST.mentions = ST.mentions || {}; (j.organic_results || []).forEach(x => { if (!x.link || /tritorc\.com/i.test(host(x.link))) return; const old = st[x.link]; st[x.link] = { title: (x.title || '').slice(0, 140), source: host(x.link), date: serpDate(x.date) || (old && old.date) || '', first: old ? old.first : yday() }; }); } catch (e) { errs.push('Tritorc mentions (SerpAPI): ' + e.message); } });
    // one region per run, in rotation (GCC, India, Africa); the other regions keep their last result
    ST.regionSerp = ST.regionSerp || {}; const g = REGIONS[Math.floor(Date.now() / (7 * 864e5)) % REGIONS.length];
    jobs.push(async () => { try { if (!take()) return; const j = await serp({ engine: 'google', q: g.q, gl: g.gl, num: 10 }); ST.regionSerp[g.region] = { q: g.q, at: today(), top: (j.organic_results || []).slice(0, 10).map(x => ({ pos: x.position, domain: host(x.link), title: (x.title || '').slice(0, 80) })) }; } catch (e) { errs.push('Region ' + g.region + ' (SerpAPI): ' + e.message); } });
    await pool(jobs, 4); ST.serpAt = new Date().toISOString(); ST.serpUsed = count.n; ST.serpRun = (ST.serpRun || 0) + 1; ST.serpLast = chan;
  }

  let scanning = false;
  async function scan(force, serpForce) {
    if (scanning) return; if (!force && ST.scanAt && Date.now() - Date.parse(ST.scanAt) < 20 * 3600000) return; scanning = true;
    const errs = [];
    try {
      for (const c of CFG.competitors) { const rec = ST.comps[c.id] = ST.comps[c.id] || { posts: [], urls: {}, social: {} }; try { errs.push(...await scanSite(c, rec)); } catch (e) { errs.push(c.name + ': ' + e.message); } await scanNews(c, rec, errs); await scanYoutube(c, rec, errs); if (CFG.octoparse.username || CFG.octoparse.apiKey) await scanSocial(c, rec, errs); }
      await scanBrand(errs);
      if (CFG.serpKey && (serpForce || !ST.serpAt || Date.now() - Date.parse(ST.serpAt) > 5 * 864e5)) await scanSerp(errs);
      if (CFG.octoparse.username || CFG.octoparse.apiKey) await scanBacklinks(errs);
      refilterSocial(); ST.scanAt = new Date().toISOString(); ST.errors = errs.slice(0, 20); saveSt();
    } finally { scanning = false; }
    return { scanAt: ST.scanAt, errors: ST.errors };
  }

  /* ---- facts for the e-mail ---- */
  const inR = (d, f, t) => d && d >= f && d <= t;
  const STOP = new Set('the and for with from that this your our are you how what why who new into about more best all can has have will not but out use using its their one two get was were than then also over under per via a an of in on to at by is it as or be we'.split(' '));
  async function facts(W, noScan) {
    if (!noScan) await scan(false).catch(() => { });
    const comps = [], tags = {}, words = {}, regionHits = [], regRx = /(GCC|Middle East|MENA|UAE|Dubai|Saudi|KSA|Qatar|Kuwait|Oman|Bahrain|Iraq|Africa|South Africa|Nigeria|India|Mumbai|Gujarat)/i;
    const feedText = (t) => { (String(t).match(/#\w{3,}/g) || []).forEach(h => tags[h.toLowerCase()] = (tags[h.toLowerCase()] || 0) + 1); String(t).toLowerCase().replace(/#\w+/g, ' ').split(/[^a-z0-9-]+/).forEach(w => { if (w.length > 3 && !STOP.has(w) && !/^\d+$/.test(w)) words[w] = (words[w] || 0) + 1; }); };
    const topPosts = [], recent = [];
    for (const c of CFG.competitors) {
      const rec = ST.comps[c.id] || { posts: [], urls: {}, social: {} }, row = { name: c.name, hasSite: !!(c.website || c.feed), hasSocial: !!(c.tasks || c.youtube || c.news !== false), site: null, social: {} };
      const pw = (rec.posts || []).filter(p => inR(p.date, W.from, W.to)), pp = (rec.posts || []).filter(p => inR(p.date, W.pFrom, W.pTo));
      const urls = Object.entries(rec.urls || {}), newPages = urls.filter(([, u]) => inR(u.first, W.from, W.to)), upd = urls.filter(([, u]) => inR(u.lastmod, W.from, W.to));
      if (row.hasSite) row.site = { posts: pw.length, prev: pp.length, newPages: newPages.length, updated: upd.length, pages: urls.length, baseline: rec.baseline, latest: (rec.posts || [])[0] || null, why: rec.why || '', scanned: rec.scanned || '' }; (rec.posts || []).filter(p => p.date).forEach(p => recent.push({ comp: c.name, ch: 'Website', date: p.date, text: p.title, url: p.url }));
      pw.forEach(p => { feedText(p.title); topPosts.push({ comp: c.name, ch: 'Website', date: p.date, text: p.title, url: p.url, score: 0 }); if (regRx.test(p.title)) regionHits.push(c.name + ': ' + p.title); });
      newPages.slice(0, 6).forEach(([u]) => { const slug = decodeURIComponent(u.replace(/^https?:\/\/[^/]+/, '').replace(/[-_/]+/g, ' ')).trim(); if (regRx.test(slug)) regionHits.push(c.name + ' new page: ' + slug.slice(0, 80)); });
      for (const [ch, store] of Object.entries(rec.social || {})) {
        const all = Object.values(store), dateOfP = p => p.date || p.seen || '', wk = all.filter(p => inR(dateOfP(p), W.from, W.to)), pv = all.filter(p => inR(dateOfP(p), W.pFrom, W.pTo));
        const newest = all.filter(p => dateOfP(p)).sort((a, b) => dateOfP(b).localeCompare(dateOfP(a)))[0]; row.social[ch] = { v: wk.length, prev: pv.length, total: all.length, latest: newest ? { text: newest.text.slice(0, 90), date: dateOfP(newest) } : null }; all.filter(p => p.date).forEach(p => recent.push({ comp: c.name, ch, date: p.date, approx: !!p.approx, text: p.text.slice(0, 240), url: p.url, likes: p.likes, views: p.views }));
        wk.forEach(p => { feedText(p.text); const sc = p.likes + p.comments * 3 + p.shares * 3 + Math.round(p.views / 50); topPosts.push({ comp: c.name, ch, date: dateOfP(p), approx: !!p.approx, text: p.text.slice(0, 240), url: p.url, likes: p.likes, comments: p.comments, shares: p.shares, views: p.views, score: sc }); if (regRx.test(p.text)) regionHits.push(c.name + ' (' + ch + '): ' + p.text.slice(0, 120)); });
      }
      comps.push(row);
    }
    const bl = Object.values(ST.backlinks || {}), newBl = bl.filter(b => inR(b.first, W.from, W.to)), mn = Object.values(ST.mentions || {}), mWeek = mn.filter(m => inR(m.date, W.from, W.to) || inR(m.first, W.from, W.to));
    const regionSerp = Object.entries(ST.regionSerp || {}).map(([region, v]) => { const top = v.top || [], tr = top.find(t => /tritorc/i.test(t.domain)), rivals = []; for (const cc of CFG.competitors) { const hh = host(cc.website), nk = nameKey(cc).replace(/\s+/g, ''); const f = top.find(t => (hh && t.domain.endsWith(hh)) || t.domain.replace(/[^a-z]/g, '').includes(nk.replace(/[^a-z]/g, '')) || String(t.title).toLowerCase().replace(/\s+/g, '').includes(nk.replace(/[^a-z]/g, ''))); if (f) rivals.push({ name: cc.name, pos: f.pos }); } return { region, query: v.q, at: v.at, tritorcPos: tr ? tr.pos : null, rivals, top3: top.slice(0, 3).map(t => t.domain) }; });
    recent.sort((a, b) => String(b.date).localeCompare(String(a.date))); const rw = {}, rt = {}, rregion = []; recent.slice(0, 40).forEach(p => { (String(p.text).match(/#\w{3,}/g) || []).forEach(h => rt[h.toLowerCase()] = (rt[h.toLowerCase()] || 0) + 1); String(p.text).toLowerCase().replace(/#\w+/g, ' ').split(/[^a-z0-9-]+/).forEach(w => { if (w.length > 3 && !STOP.has(w) && !/^\d+$/.test(w) && w !== p.comp.toLowerCase()) rw[w] = (rw[w] || 0) + 1; }); if (regRx.test(p.text) && rregion.length < 5) rregion.push({ comp: p.comp, ch: p.ch, date: p.date, text: String(p.text).slice(0, 110) }); });
    const mnSorted = mn.filter(m => m.date).sort((a, b) => b.date.localeCompare(a.date));
    return { regionSerp, serp: !!CFG.serpKey, recent: recent.slice(0, 6), recentWords: Object.entries(rw).sort((a, b) => b[1] - a[1]).slice(0, 8).map(x => x[0]), recentTags: Object.entries(rt).sort((a, b) => b[1] - a[1]).slice(0, 6), recentRegion: rregion, latestMentions: mnSorted.slice(0, 3).map(m => ({ title: m.title, source: m.source, date: m.date })), comps, topPosts: topPosts.sort((a, b) => b.score - a.score || String(b.date).localeCompare(String(a.date))).slice(0, 8), hashtags: Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 10), words: Object.entries(words).sort((a, b) => b[1] - a[1]).slice(0, 10).map(x => x[0]), regionHits: regionHits.slice(0, 8), mentions: { total: mn.length, week: mWeek.length, items: mWeek.slice(0, 6).map(m => ({ title: m.title, source: m.source, date: m.date })) }, backlinks: { configured: !!CFG.backlinkTasks, total: bl.length, fresh: newBl.slice(0, 8).map(b => ({ from: b.from, anchor: b.anchor })), freshCount: newBl.length }, octoparse: !!(CFG.octoparse.username || CFG.octoparse.apiKey), scanAt: ST.scanAt, errors: ST.errors || [] };
  }

  const view = () => ({ octoparse: { username: CFG.octoparse.username, hasPassword: !!CFG.octoparse.password, hasKey: !!CFG.octoparse.apiKey }, hasSerp: !!CFG.serpKey, serpAt: ST.serpAt || '', serpUsed: ST.serpUsed || 0, backlinkTasks: CFG.backlinkTasks, brandQuery: CFG.brandQuery, competitors: CFG.competitors, scanAt: ST.scanAt, errors: ST.errors || [], summary: CFG.competitors.map(c => { const r = ST.comps[c.id] || {}; return { id: c.id, found: pinUrls({ linkedin: (r.acc || {}).linkedin, instagram: (r.acc || {}).instagram, youtube: (r.acc || {}).youtube }), posts: (r.posts || []).length, pages: Object.keys(r.urls || {}).length, social: Object.fromEntries(Object.entries(r.social || {}).map(([k, v]) => [k, Object.keys(v).length])) }; }) });
  function setCfg(b) {
    if (b.octoparse) { if (b.octoparse.apiKey) CFG.octoparse.apiKey = String(b.octoparse.apiKey).trim(); if (b.octoparse.username != null) CFG.octoparse.username = String(b.octoparse.username).trim(); if (b.octoparse.password) { CFG.octoparse.password = String(b.octoparse.password); tok = { v: '', exp: 0 }; } }
    if (b.serpKey) CFG.serpKey = String(b.serpKey).trim();
    if (b.brandQuery != null) CFG.brandQuery = String(b.brandQuery).slice(0, 200);
    if (b.backlinkTasks != null) CFG.backlinkTasks = String(b.backlinkTasks).slice(0, 500);
    if (Array.isArray(b.competitors)) CFG.competitors = b.competitors.slice(0, 20).map((c, i) => ({ id: String(c.id || 'c' + Date.now().toString(36) + i), name: String(c.name || '').trim().slice(0, 60), website: String(c.website || '').trim().slice(0, 200), feed: String(c.feed || '').trim().slice(0, 300), linkedin: String(c.linkedin || '').trim().slice(0, 300), instagram: String(c.instagram || '').trim().slice(0, 300), youtube: String(c.youtube || '').trim().slice(0, 300), query: String(c.query || '').trim().slice(0, 200), news: c.news !== false, tasks: String(c.tasks || '').trim().slice(0, 300) })).filter(c => c.name);
    const changed = CFG.competitors.some(x => { const rec = ST.comps[x.id]; const w = String(x.website || x.feed || ''); return w && (!rec || !rec.scanned || (rec.siteKey && !String(rec.siteKey).includes(w.replace(/^https?:\/\//, '').replace(/\/+$/, '')))); });
    if (changed) { ST.scanAt = ''; saveSt(); }
    saveCfg(); return view();
  }
  async function ping() { const hd = await opHead(); const r = await fetch('https://openapi.octoparse.com/taskGroup', { headers: hd, signal: AbortSignal.timeout(20000) }); const j = await r.json().catch(() => ({})); return { status: r.status, body: JSON.stringify(j).slice(0, 300) }; }
  async function serpAccount() { if (!CFG.serpKey) throw new Error('No SerpAPI key saved'); const r = await fetch('https://serpapi.com/account?api_key=' + encodeURIComponent(CFG.serpKey)), j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error('SerpAPI: ' + (j.error || r.status)); return { plan: j.plan_name, left: j.total_searches_left, perMonth: j.searches_per_month, used: j.this_month_usage }; }
  async function testOctoparse(taskId) {
    if (!taskId) return ping(); const rows = await opRows(taskId), keys = rows[0] ? Object.keys(rows[0]).slice(0, 12) : []; return { rows: rows.length, columns: keys, sample: rows[0] ? normRow(rows[0], Date.now()) : null }; }
  /* read-only copy of what has been collected, without keys: used by the Competitor watch tab */
  const raw = () => ({ scanAt: ST.scanAt || "", serpAt: ST.serpAt || "", errors: ST.errors || [], competitors: CFG.competitors.map(c => ({ id: c.id, name: c.name, website: c.website, reads: pinUrls(c) })), comps: ST.comps || {} });
  return { raw, facts, scan, view, setCfg, testOctoparse, parseTasks, ping, serpAccount };
};
