'use strict';
/* Summary e-mail: builds the digest from live data, sends it by Brevo or SMTP, runs on the schedule an admin chose (schedule.js; Mondays 08:00 IST until changed). */
const net = require('net'), tls = require('tls');
const { cleanSchedule, datesOf, describe, describeDates, dueSlot, nextSlot, niceDate, slotText, today } = require('./schedule.js');

module.exports = function (ctx) {
  const { rd, wr, send, readBody } = ctx;
  ctx.cw = require('./compwatch.js')({ rd, wr });
  const DEF = { enabled: false, recipients: [], greeting: 'Hi team,', provider: 'outlook', groqKey: '', groqModel: 'openai/gpt-oss-120b', fromEmail: '', fromName: 'Tritorc Content Engine', brevoKey: '', smtp: { host: '', port: 465, user: '', pass: '' }, schedule: null, scheduleAt: 0, lastSlot: '', log: [] };
  let C = Object.assign({}, DEF, rd('digest.json', {})); C.smtp = Object.assign({}, DEF.smtp, C.smtp || {});
  const save = () => wr('digest.json', C);
  if (!C.schedule) { C.schedule = { on: true, freq: 'weekly', weekday: 1, time: '08:00', range: 'week' }; C.scheduleAt = Date.now(); save(); } // first start with this version: Mondays 08:00, last week, as before
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const IST = () => new Date(Date.now() + 19800000), iso = d => d.toISOString().slice(0, 10);
  const addDays = (s, n) => iso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'], DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const nice = (s, wd) => { const d = new Date(s + 'T00:00:00Z'); return (wd ? DAY[d.getUTCDay()] + ' ' : '') + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; };
  const inr = n => n >= 1e7 ? 'Rs ' + (n / 1e7).toFixed(2) + ' Cr' : n >= 1e5 ? 'Rs ' + (n / 1e5).toFixed(2) + ' L' : 'Rs ' + Math.round(n || 0).toLocaleString('en-IN');
  const num = n => Math.round(n || 0).toLocaleString('en-IN');
  const sum = a => (a || []).reduce((s, x) => s + (x.v || 0), 0);
  const inRange = (d, f, t) => d >= f && d <= t;

  /* the dates of the e-mail, seen from "at": the planned time for an automatic send, now for a preview */
  function period(at) {
    const S = C.schedule, yest = addDays(today(at), -1), d = datesOf(S.range, new Date(at), S.from, S.to > yest && S.from <= yest ? yest : S.to);
    return { from: d.from, to: d.to, pFrom: d.prevFrom, pTo: d.prevTo, d30: addDays(d.to, -29), days: Math.round((Date.parse(d.to) - Date.parse(d.from)) / 864e5) + 1, week: S.range === 'week', recent: ['7', 'week', '30'].includes(S.range), key: [S.range, d.from, d.to, C.enabled && describe(S)].join('|') };
  }
  const WEEK = { now: 'this week', Now: 'This week', part: 'this week', before: 'the week before', last: 'last week', col: 'This week', prev: 'Previous week', of: 'the week', next: 'for next week', soon: 'next week', our: 'Our week', own: 'our own week' };
  const SPAN = { now: 'in this period', Now: 'In this period', part: 'this period', before: 'the period before', last: 'in the period before', col: 'This period', prev: 'Previous period', of: 'the period', next: 'to make next', soon: 'the next email', our: 'Our results', own: 'our own results' };
  let say = WEEK; // the wording that fits the chosen dates, set at the start of build()

  /* ---------- gather the facts ---------- */
  async function facts(W) {
    const db = ctx.DB(), F = { week: W, notes: [] };
    const t = async (name, fn) => { try { try { return await fn(); } catch (e) { if (!/429/.test(e.message)) throw e; for (let k = 0; k < 3; k++) { await new Promise(r => setTimeout(r, 12000)); try { return await fn(); } catch (e2) { if (!/429/.test(e2.message) || k === 2) throw e2; } } } } catch (e) { F.notes.push(name + ' (' + String(e.message).slice(0, 80) + ')'); return null; } };
    const [search, qs, pgs, sales, orders, leads, ads, zd, runo] = await Promise.all([
      t('Search Console clicks', async () => { const [a, b, c] = await Promise.all([ctx.gscSeries('clicks', W.from, W.to, 'day'), ctx.gscSeries('clicks', W.pFrom, W.pTo, 'day'), ctx.gscSeries('clicks', W.d30, W.to, 'day')]); return { v: sum(a), prev: sum(b), d30: sum(c) }; }),
      t('Search Console queries', async () => (await ctx.gscRows('query', W.from, W.to, 8)).map(r => ({ q: r.keys[0], clicks: r.clicks, impr: r.impressions, pos: Math.round(r.position * 10) / 10 }))),
      t('Search Console pages', async () => (await ctx.gscRows('page', W.from, W.to, 5)).map(r => ({ url: r.keys[0], clicks: r.clicks }))),
      t('ERP Next sales', async () => { const [a, b, c] = await Promise.all([ctx.erpSalesSeries(W.from, W.to, 'day'), ctx.erpSalesSeries(W.pFrom, W.pTo, 'day'), ctx.erpSalesSeries(W.d30, W.to, 'day')]); return { v: sum(a), prev: sum(b), d30: sum(c) }; }),
      t('ERP Next large orders', async () => { const j = await ctx.erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(['name', 'customer', 'posting_date', 'net_total']), filters: JSON.stringify([['docstatus', '=', 1], ['posting_date', '>=', W.from], ['posting_date', '<=', W.to], ['net_total', '>=', 500000]]), order_by: 'net_total desc', limit_page_length: 5 }); return (j.data || []).map(i => ({ customer: i.customer, total: i.net_total, date: i.posting_date })); }),
      t('GA4 leads', async () => { const [a, b, c] = await Promise.all([ctx.ga4Leads(W.from, W.to, 'day'), ctx.ga4Leads(W.pFrom, W.pTo, 'day'), ctx.ga4Leads(W.d30, W.to, 'day')]); return { v: sum(a), prev: sum(b), d30: sum(c) }; }),
      t('Google Ads', async () => { const g = await ctx.googleAds(30), back = Math.ceil((Date.now() - Date.parse(W.pFrom)) / 864e5), by = ((back > 30 ? await ctx.googleAds(back) : g).byDay || []).map(x => Array.isArray(x) ? { d: x[0], c: +(x[1] && x[1].cost != null ? x[1].cost : x[1]) || 0 } : { d: x.d || x.date, c: +(x.cost != null ? x.cost : x.c) || 0 }); const cost = (f, to) => by.filter(x => inRange(x.d, f, to)).reduce((s, x) => s + x.c, 0); return { v: cost(W.from, W.to), prev: cost(W.pFrom, W.pTo), d30: g.totals.cost, clicks30: g.totals.clicks, leads30: g.totals.leads, camps: (g.campaigns || []).slice().sort((a, b) => b.cost - a.cost).slice(0, 3).map(c => ({ name: c.name, cost: c.cost, clicks: c.clicks, leads: c.leads })) }; }),
      t('Zendesk', async () => { await ctx.zdSeries('2000-01-01', '2999-01-01', 'day'); const d = ctx.zdDates(); return { v: d.filter(x => inRange(x, W.from, W.to)).length, prev: d.filter(x => inRange(x, W.pFrom, W.pTo)).length, d30: d.filter(x => inRange(x, W.d30, W.to)).length }; }),
      t('Runo calls', async () => { const first = iso(new Date(Date.now() - 30 * 864e5)); if (W.from < first) throw new Error('call records go back 30 days only'); const old = W.pFrom < first, r = await ctx.runoCalls(), L = r.list || [], wk = L.filter(x => inRange(x.d, W.from, W.to)), pv = L.filter(x => inRange(x.d, W.pFrom, W.pTo)), reg = {}; wk.forEach(x => { if (x.du > 0) reg[x.rg || 'Other'] = (reg[x.rg || 'Other'] || 0) + 1; }); return { v: wk.length, ans: wk.filter(x => x.du > 0).length, prev: old ? null : pv.length, prevAns: old ? null : pv.filter(x => x.du > 0).length, regions: Object.entries(reg).sort((a, b) => b[1] - a[1]) }; })
    ]);
    Object.assign(F, { search, qs, pgs, sales, orders, leads, ads, zd, runo });
    const lib = db.library || [], wk = lib.filter(x => inRange(x.published, W.from, W.to)), pv = lib.filter(x => inRange(x.published, W.pFrom, W.pTo));
    F.content = { v: wk.length, prev: pv.length, d30: lib.filter(x => inRange(x.published, W.d30, W.to)).length, items: wk.slice(0, 5).map(x => ({ title: String(x.title).replace(/\s+/g, ' ').slice(0, 90), channel: x.channel })) };
    F.comp = { posts30: (db.compPosts || []).filter(x => inRange(x.date, W.d30, W.to)).length, ads: (db.compAds || []).length, names: [...new Set((db.compAds || []).map(a => a.comp))].slice(0, 5) };
    const regRx = /(GCC|KSA|UAE|Saudi|Qatar|Oman|Kuwait|Bahrain|Africa|Nigeria|Kenya|Egypt|India)/i;
    F.regions = { runoWeek: F.runo && F.runo.regions.length ? F.runo.regions : null, runo30: (db.voc || []).filter(v => /^runo-r-/.test(v.id)).map(v => [v.region, v.count]).sort((a, b) => b[1] - a[1]).slice(0, 6), sales: await t('ERP Next sales by territory', async () => { const j = await ctx.erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(['territory', 'net_total']), filters: JSON.stringify([['docstatus', '=', 1], ['posting_date', '>=', W.from], ['posting_date', '<=', W.to]]), limit_page_length: 1000 }), m = {}; (j.data || []).forEach(i => { const k = i.territory || 'Unassigned'; m[k] = (m[k] || 0) + (i.net_total || 0); }); return Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 6); }), adsByRegion: F.ads ? F.ads.camps.filter(c => regRx.test(c.name)).map(c => ({ name: c.name, cost: c.cost, leads: c.leads })) : [] };
    F.topics = (db.voc || []).filter(v => v.tk).sort((a, b) => b.count - a.count).slice(0, 5).map(v => ({ topic: v.topic, count: v.count }));
    const iscore = i => ((i.ev || {}).vol || 0) + ((i.ev || {}).voc || 0) * 50 + (['voc', 'search', 'competitor'].includes(i.source) ? 1e7 : 0);
    F.ideas = (db.ideas || []).filter(i => i.status === 'suggested').sort((a, b) => iscore(b) - iscore(a)).slice(0, 3).map(i => ({ topic: i.topic, evidence: i.evidence, channels: (i.channels || []).join(', ') }));
    return F;
  }

  const chg = (v, p) => p ? (v >= p ? '+' : '') + Math.round((v - p) / p * 100) + '%' : (v ? 'new' : '-');
  function rows(F) {
    const l30 = F.week.recent ? 'last 30 days: ' : '30 days to ' + nice(F.week.to) + ': ', R = [], add = (label, v, p, fmt, note) => R.push([label, fmt(v), p == null ? '-' : fmt(p), p == null ? '' : chg(v, p), note || '']);
    if (F.search) add('Google search clicks (tritorc.com)', F.search.v, F.search.prev, num, F.search.d30 ? l30 + num(F.search.d30) : '');
    if (F.leads) add('Website leads (GA4 form and call events)', F.leads.v, F.leads.prev, num, l30 + num(F.leads.d30));
    if (F.sales) add('Sales invoiced (ERP Next)', F.sales.v, F.sales.prev, inr, l30 + inr(F.sales.d30));
    if (F.ads) add('Google Ads spend', F.ads.v, F.ads.prev, inr, 'last 30 days: ' + inr(F.ads.d30) + ', ' + num(F.ads.clicks30) + ' clicks, ' + num(F.ads.leads30) + ' leads');
    if (F.zd) add('Zendesk conversations', F.zd.v, F.zd.prev, num, l30 + num(F.zd.d30));
    if (F.runo) add('Phone calls (Runo), answered', F.runo.ans, F.runo.prevAns, num, num(F.runo.v) + ' calls in total, ' + num(F.runo.v - F.runo.ans) + ' unanswered');
    if (F.content) add('Pieces published (website, Facebook, Meta ads)', F.content.v, F.content.prev, num, l30 + num(F.content.d30));
    return R;
  }
  function localText(F) { // the prose the AI would otherwise write, built from the numbers
    const W = F.week, out = { top: [], ideas: [] };
    const moves = [];
    if (F.search && F.search.prev) moves.push(['Search clicks', F.search.v, F.search.prev]);
    if (F.leads && F.leads.prev) moves.push(['Website leads', F.leads.v, F.leads.prev]);
    if (F.sales && F.sales.prev) moves.push(['Sales invoiced', F.sales.v, F.sales.prev]);
    if (F.runo && F.runo.prevAns) moves.push(['Answered phone calls', F.runo.ans, F.runo.prevAns]);
    moves.sort((a, b) => Math.abs((b[1] - b[2]) / b[2]) - Math.abs((a[1] - a[2]) / a[2]));
    const m = moves[0];
    out.headline = m ? 'The biggest move of ' + say.of + ': ' + m[0].toLowerCase() + ' ' + (m[1] >= m[2] ? 'rose' : 'fell') + ' ' + Math.abs(Math.round((m[1] - m[2]) / m[2] * 100)) + '% against ' + say.before + '.' + (F.orders && F.orders.length ? ' The largest order was ' + F.orders[0].customer + ' at ' + inr(F.orders[0].total) + '.' : '') : 'Not enough comparable data ' + say.now + ' to call a single headline.';
    if (F.pgs && F.pgs[0]) out.top.push('Our top page by search clicks: ' + (F.pgs[0].url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/$/, '') || 'the homepage') + ' with ' + num(F.pgs[0].clicks) + ' clicks.');
    if (F.qs && F.qs[0]) out.top.push('Top search query: "' + F.qs[0].q + '" with ' + num(F.qs[0].clicks) + ' clicks at average position ' + F.qs[0].pos + '.');
    (F.orders || []).slice(0, 2).forEach(o => out.top.push('Large order: ' + o.customer + ', ' + inr(o.total) + ' on ' + nice(o.date) + '.'));
    if (F.ads && F.ads.camps[0]) out.top.push('Biggest Google Ads campaign by spend over 30 days: ' + F.ads.camps[0].name + ', ' + inr(F.ads.camps[0].cost) + ', ' + num(F.ads.camps[0].clicks) + ' clicks, ' + num(F.ads.camps[0].leads) + ' leads.');
    if (F.content && F.content.items[0]) out.top.push('Published ' + say.now + ': ' + F.content.items[0].title + ' (' + F.content.items[0].channel + ').');
    if (F.topics[0]) out.top.push('Most asked customer topic: ' + F.topics[0].topic + ' (' + F.topics[0].count + ').');
    out.keywords = (F.qs && F.qs.length ? 'Top search words ' + say.now + ': ' + F.qs.slice(0, 6).map(q => '"' + q.q + '"').join(', ') + '. ' : '') + (F.topics.length ? 'Customers asked most about: ' + F.topics.map(t => t.topic.replace(/\s*\(.*$/, '')).join('; ') + '. ' : '') + (F.comp.posts30 ? 'Competitor blog posts seen in the last 30 days: ' + F.comp.posts30 + '.' : 'No new competitor blog posts found in the last 30 days.');
    { const R = F.regions, bits = []; if (R.sales && R.sales.length) bits.push('Sales invoiced ' + say.now + ' by territory: ' + R.sales.map(x => x[0] + ' ' + inr(x[1])).join(', ') + '.'); if (R.runoWeek) bits.push('Answered phone calls ' + say.now + ' by region: ' + R.runoWeek.slice(0, 6).map(x => x[0] + ' ' + x[1]).join(', ') + '.'); else if (R.runo30.length) bits.push('Phone calls by region over the last 30 days (' + say.part + ' alone was not readable): ' + R.runo30.map(x => x[0] + ' ' + x[1]).join(', ') + '.'); if (R.adsByRegion.length) bits.push('Regional Google Ads campaigns over 30 days: ' + R.adsByRegion.map(c => c.name + ' (' + inr(c.cost) + ', ' + c.leads + ' leads)').join('; ') + '.'); out.regions = bits.length ? bits.join(' ') : 'No regional breakdown could be read ' + say.now + '.'; }
    out.ideas = F.ideas.map(i => ({ title: i.topic, body: i.evidence + (i.channels ? '. Suggested channels: ' + i.channels + '.' : '') }));
    return out;
  }
  const parseAI = (txt, local) => { const a = txt.indexOf('{'), b = txt.lastIndexOf('}'); if (a < 0) throw new Error('the model did not return JSON'); const o = JSON.parse(txt.slice(a, b + 1));
    return { headline: o.headline || local.headline, top: Array.isArray(o.top) && o.top.length ? o.top.slice(0, 5).map(String) : local.top, keywords: (Array.isArray(o.keywords) ? o.keywords.length : o.keywords) ? o.keywords : local.keywords, regions: (Array.isArray(o.regions) ? o.regions.length : o.regions) ? o.regions : local.regions, ideas: Array.isArray(o.ideas) && o.ideas.length ? o.ideas.slice(0, 3).map(i => ({ title: String(i.title || ''), body: String(i.body || '') })) : local.ideas }; };
  async function groqCall(model, prompt) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + C.groqKey, 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], temperature: 0.3, max_completion_tokens: 4000, response_format: { type: 'json_object' } }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Groq ' + model + ': ' + ((j.error && j.error.message) || r.status));
    return (((j.choices || [])[0] || {}).message || {}).content || '';
  }
  const span = W => W.week ? '' : ' The facts cover ' + niceDate(W.from) + ' to ' + niceDate(W.to) + ' (' + W.days + ' days), not one calendar week: write "this period", never "this week".';
  async function aiText(F, local) { // Groq first, then Claude; the numbers stay as computed
    const K = F.week.week ? 'ThisWeek' : 'ThisPeriod';
    const prompt = 'You write a marketing digest for Tritorc, an Indian maker of hydraulic torque wrenches and bolting tools. Use ONLY the facts in the JSON. Never invent numbers, names or events. Keep every money amount exactly in the Rs, L and Cr style given and never convert units. Plain, direct, short sentences, no hype. Return ONLY JSON with keys: headline (2 to 3 sentences on what changed ' + say.now + ' and why it matters), top (array of up to 5 short strings, each one notable item with why it is worth studying, in this order of the facts: pages, queries, orders, campaigns, content, topics), keywords (array of 3 to 5 short bullet strings, one fact per bullet: search words, customer topics, competitor activity), regions (array of 3 to 5 short bullet strings, one per region or fact, e.g. one for GCC, one for India sales by territory with at most the top 3 territories, one for Africa, one for regional ads; use regionData: sales by territory, calls by region, regional ad campaigns; use whatever is present, state the period of each figure exactly as its key says, and do not say data is missing if any part of regionData has values), ideas (array of exactly 3 objects {title, body} for content Tritorc should make next, using the suggested ideas and the data).' + span(F.week) + '\n\nFACTS:\n' + JSON.stringify({ week: F.week, rows: rows(F), queries: F.qs, pages: F.pgs, orders: F.orders, ads: F.ads && F.ads.camps, regionData: { ['callsByRegion' + K]: F.regions.runoWeek, ['callsByRegionLast30DaysNot' + K]: F.regions.runoWeek ? null : F.regions.runo30, ['salesInvoiced' + K + 'ByTerritory']: (F.regions.sales || []).map(x => [x[0], inr(x[1])]), regionalGoogleAdsCampaignsLast30Days: F.regions.adsByRegion.map(c => ({ name: c.name, spend: inr(c.cost), leads: c.leads })) }, content: F.content, topics: F.topics, competitors: F.comp, suggestedIdeas: F.ideas });
    let lastErr = null;
    if (C.groqKey) for (const m of [...new Set([C.groqModel, 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'].filter(Boolean))]) { try { const t = parseAI(await groqCall(m, prompt), local); t.by = 'Groq (' + m + ')'; return t; } catch (e) { lastErr = e; } }
    const key = ctx.sec('claude', 'key');
    if (key) { try {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: ctx.val('claude', 'model') || 'claude-sonnet-5-5', max_tokens: 1800, messages: [{ role: 'user', content: prompt }] }) });
      const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'Claude answered ' + r.status);
      const t = parseAI((j.content || []).map(c => c.text || '').join(''), local); t.by = 'Claude'; return t; } catch (e) { lastErr = e; } }
    if (lastErr) throw lastErr; return null;
  }

  /* ---------- build the e-mail (the same six parts every week) ---------- */
  /* ---------- part 2: competitor watch ---------- */
  async function referrals(W) {
    const rows = await ctx.ga4Run({ dateRanges: [{ startDate: W.from, endDate: W.to }, { startDate: W.pFrom, endDate: W.pTo }], dimensions: [{ name: 'sessionSource' }], metrics: [{ name: 'sessions' }], dimensionFilter: { filter: { fieldName: 'sessionMedium', stringFilter: { matchType: 'EXACT', value: 'referral' } } }, limit: 100 });
    const wk = {}, pv = {}; rows.forEach(r => { const d = r.dimensionValues, n = +r.metricValues[0].value; ((d[1] && d[1].value === 'date_range_1') ? pv : wk)[d[0].value] = n; });
    const noise = /(sendib|brevo|mailchimp|mail\.|email|outlook|gmail|doubleclick|googleads|googlesyndication|zendesk|runo|tritorc\.com|localhost|lnkd\.in|t\.co$)/i, top = Object.entries(wk).filter(([k]) => !noise.test(k)).sort((a, b) => b[1] - a[1]), fresh = top.filter(([k]) => !(k in pv));
    return { total: top.reduce((s, x) => s + x[1], 0), prevTotal: Object.values(pv).reduce((s, x) => s + x, 0), top: top.slice(0, 6), fresh: fresh.slice(0, 6) };
  }
  const bestOf = (cf, name) => cf.topPosts.find(p => p.comp === name);
  const dshort = s => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s || ''); return m ? (+m[3]) + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+m[2] - 1] + ' ' + m[1] : ''; };
  const chL = ch => ({ news: 'News', youtube: 'Video', linkedin: 'LinkedIn', instagram: 'Instagram' }[ch] || ch);
  const clean = t => String(t || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  const clip = (t, n) => { t = clean(t); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
  const tidy = t => clean(t).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s*#?\s*\.\.\.\s*$/, '…').replace(/^"+|"+$/g, '').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s*\.\.\.\s*-\s*/g, ' – ').replace(/\s+/g, ' ').trim();
  /* Google cuts titles and snippets with "...": keep only what is complete (whole sentences) instead of showing a dangling fragment */
  const sentenceClip = (t, n) => { t = String(t || '').trim(); if (t.length <= n) return t; const cut = t.slice(0, n), i = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? ')); return i > 40 ? cut.slice(0, i + 1) : cut.replace(/\s+\S*$/, '') + '…'; };
  function postText(raw) {
    let t = clean(raw).replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '').replace(/\s+/g, ' ').trim(), title = '', body = t;
    t = t.replace(/(?:Instagram\s*-\s*)?(?:Photo|Video|Reel) by [^.]*? on [A-Z][a-z]+ \d{1,2}, \d{4}\.?/g, '').replace(/May be an? (?:image|photo|video)[^.]*\.?/gi, '').replace(/^[^-]{0,70}'s Post\s*-\s*/, '').replace(/^[\s.\-–]+|[\s\-–]+$/g, '').replace(/\s+/g, ' ');
    t = t.replace(/^(.{12,}?)\s+-\s+\1\.?$/, '$1'); body = t;
    const m = /^(.*?)\s*\.\.\.\s+-\s+(.*)$/.exec(t); // a title that Google cut with "..." followed by the snippet
    if (m) { const k = Math.max(m[1].lastIndexOf('. '), m[1].lastIndexOf('! '), m[1].lastIndexOf('? '), /[.!?]$/.test(m[1]) ? m[1].length - 1 : -1); title = k > 5 ? m[1].slice(0, k + 1) : ''; body = m[2]; }
    const truncated = /(\.\.\.|…)\s*$/.test(body); body = body.replace(/\s*#?\s*(\.\.\.|…)\s*$/, '').replace(/\s+#\w*$/, '');
    if (truncated) { const i = Math.max(body.lastIndexOf('. '), body.lastIndexOf('! '), body.lastIndexOf('? ')), j = Math.max(body.lastIndexOf('.'), body.lastIndexOf('!'), body.lastIndexOf('?')); const cutAt = i > 30 ? i : (j > 30 && j === body.length - 1 ? j : -1); if (cutAt > 0) body = body.slice(0, cutAt + 1); }
    const out = sentenceClip((title ? title + ' ' : '') + body.replace(/^"+|"+$/g, ''), 260).replace(/^[\s.\-–…]+/, ''); return out.length < 25 ? '' : out;
  }
  const topItem = p => ({ head: p.comp + ' · ' + chL(p.ch) + (p.approx ? '' : ' · ' + dshort(p.date)), text: postText(p.text) + (p.likes ? ' (' + p.likes + ' likes)' : ''), url: p.url || '' });
  /* table cells are lists of lines: "Label|text" is a bold label with text, "> text" is a smaller grey line under it */
  function cRows(cf) {
    return cf.comps.map(c => {
      const s = c.site, b = bestOf(cf, c.name);
      const blog = !s ? ['No website set'] : [(s.posts ? s.posts + ' ' + say.now + (s.prev ? ' (was ' + s.prev + ')' : '') : '0 ' + say.now)].concat(s.latest ? ['> Latest: ' + clip(s.latest.title, 70) + (s.latest.date ? ' (' + dshort(s.latest.date) + ')' : '')] : (s.posts ? [] : ['> ' + (s.why || 'no blog feed found')]));
      const pages = !s ? ['-'] : !s.pages ? ['No pages read'].concat(s.why ? ['> ' + s.why] : []) : (s.baseline && !s.newPages && !s.updated ? [s.pages + ' pages tracked', '> Changes show from ' + say.soon + ''] : [s.newPages + ' new, ' + s.updated + ' updated', '> ' + s.pages + ' tracked']);
      const order = ['news', 'youtube', 'linkedin', 'instagram'], chans = Object.keys(c.social).sort((a, z) => (order.indexOf(a) < 0 ? 9 : order.indexOf(a)) - (order.indexOf(z) < 0 ? 9 : order.indexOf(z)));
      const social = []; chans.forEach(ch => { const v = c.social[ch]; social.push(chL(ch) + '|' + (v.v ? v.v + ' ' + say.now + (v.prev ? ' (was ' + v.prev + ')' : '') : 'none ' + say.now)); if (!v.v && v.latest) social.push('> Latest: ' + clip(v.latest.text, 70) + (v.latest.date ? ' (' + dshort(v.latest.date) + ')' : '')); });
      return [c.name, blog, pages, social.length ? social : [c.hasSocial ? 'Nothing found' : 'Not tracked'], b ? [chL(b.ch) + '|' + sentenceClip(postText(b.text), 100) + (b.likes ? ' (' + b.likes + ' likes)' : '')] : ['-']];
    });
  }
  const flatCell = c => Array.isArray(c) ? c.map(l => l.startsWith('> ') ? '(' + l.slice(2) + ')' : l.replace('|', ': ')).join('; ') : String(c);
  const cellHtml = c => !Array.isArray(c) ? esc(c) : c.map(l => l.startsWith('> ') ? '<div style="color:#5f6675;font-size:12px;margin:1px 0 4px">' + esc(l.slice(2)) + '</div>' : (l.includes('|') ? '<div style="margin-top:5px"><b>' + esc(l.slice(0, l.indexOf('|'))) + '</b>: ' + esc(l.slice(l.indexOf('|') + 1)) + '</div>' : '<div>' + esc(l) + '</div>')).join('');
  const regBullets = cf => (cf.regionSerp || []).map(g => g.region + ' (Google search "' + g.query + '"): ' + (g.tritorcPos ? 'Tritorc is #' + g.tritorcPos + ' in the top 10' : 'Tritorc is not in the top 10') + (g.rivals.length ? '; competitors in the top 10: ' + g.rivals.map(x => x.name + ' #' + x.pos).join(', ') : '; no tracked competitor in the top 10') + (g.top3.length ? '. Top results: ' + g.top3.join(', ') : '') + '.');
  function cLocal(cf, ref, W, F1) {
    const posts = cf.comps.reduce((s, c) => s + (c.site ? c.site.posts : 0), 0), soc = cf.comps.reduce((s, c) => s + Object.values(c.social).reduce((a, v) => a + v.v, 0), 0), pages = cf.comps.reduce((s, c) => s + (c.site ? c.site.newPages + c.site.updated : 0), 0), off = cf.comps.filter(c => !c.hasSite).map(c => c.name);
    const o = { top: [], ideas: [] };
    o.headline = 'We watch ' + cf.comps.length + ' competitors. ' + say.Now + ' we found ' + posts + ' blog post' + (posts === 1 ? '' : 's') + ', ' + soc + ' social post' + (soc === 1 ? '' : 's') + ' and ' + pages + ' new or updated website page' + (pages === 1 ? '' : 's') + '.' + ' LinkedIn and Instagram are only partly covered (what Google has indexed).' + (off.length ? ' ' + off.join(', ') + ' have no website or social source set yet.' : '');
    o.top = cf.topPosts.slice(0, 5).map(p => (Object.assign(topItem(p), { note: '' })));
    if (!o.top.length) o.top = cf.recent.length ? [{ text: 'Nothing new from competitors ' + say.now + '. Most recent items we found:', url: '', note: '' }].concat(cf.recent.slice(0, 4).map(p => (Object.assign(topItem(p), { note: '' })))) : [{ text: 'No competitor posts or news were found yet. The first scan sets the baseline.', url: '', note: '' }];
    o.keywords = [];
    if (cf.hashtags.length) o.keywords.push('Hashtags used: ' + cf.hashtags.slice(0, 8).map(h => h[0] + ' (' + h[1] + ')').join(', ') + '.');
    if (cf.words.length) o.keywords.push('Most used words: ' + cf.words.slice(0, 8).join(', ') + '.');
    if (!o.keywords.length) { if (cf.recentWords.length) o.keywords.push('Nothing new ' + say.now + '. Words in their latest items: ' + cf.recentWords.slice(0, 8).join(', ') + '.'); if (cf.recentTags.length) o.keywords.push('Hashtags in their latest items: ' + cf.recentTags.map(h => h[0]).join(', ') + '.'); if (!o.keywords.length) o.keywords.push('No competitor text found yet to read keywords from.'); }
    o.regions = regBullets(cf).concat(cf.regionHits.length ? cf.regionHits.slice(0, 3) : []); if (!o.regions.length) o.regions = cf.regionHits.length ? cf.regionHits.slice(0, 5) : (cf.recentRegion.length ? ['Nothing new ' + say.now + '. Latest regional items found:'].concat(cf.recentRegion.slice(0, 3).map(p => p.comp + ', ' + dshort(p.date) + ' (' + p.ch + '): ' + p.text)) : ['Nothing new ' + say.now + ', and no earlier item we hold names the GCC, India or Africa.']);
    o.backlinks = [];
    if (ref) { o.backlinks.push('Referral traffic to tritorc.com from other sites: ' + ref.total + ' sessions ' + say.now + (ref.prevTotal ? ' (' + ref.prevTotal + ' ' + say.last + ')' : '') + '.'); if (ref.fresh.length) o.backlinks.push('New referring sites ' + say.now + ': ' + ref.fresh.map(x => x[0] + ' (' + x[1] + ')').join(', ') + '.'); else if (ref.top.length) o.backlinks.push('Top referring sites: ' + ref.top.slice(0, 4).map(x => x[0] + ' (' + x[1] + ')').join(', ') + '.'); }
    if (cf.mentions && cf.mentions.week) o.backlinks.push('Tritorc was mentioned on ' + cf.mentions.week + ' page' + (cf.mentions.week > 1 ? 's' : '') + ' found ' + say.now + ': ' + cf.mentions.items.slice(0, 3).map(m => (m.source || 'unknown site') + ' (' + String(m.title).slice(0, 60) + ')').join('; ') + '. These are mentions found through news search, not a full backlink count.'); else if (cf.mentions) o.backlinks.push('No new web mentions of Tritorc ' + say.now + '.' + (cf.latestMentions && cf.latestMentions.length ? ' Latest we know: ' + cf.latestMentions.slice(0, 2).map(m => (m.source || 'unknown site') + ' (' + dshort(m.date) + ')').join('; ') + '.' : ''));
    if (cf.backlinks.configured) o.backlinks.push(cf.backlinks.freshCount ? cf.backlinks.freshCount + ' new backlink' + (cf.backlinks.freshCount > 1 ? 's' : '') + ' found ' + say.now + ': ' + cf.backlinks.fresh.slice(0, 4).map(b => b.from.replace(/^https?:\/\//, '').slice(0, 50)).join(', ') + '.' : 'No new backlinks found ' + say.now + ' (' + cf.backlinks.total + ' known).');
    else o.backlinks.push('A full backlink list needs an Octoparse backlink task. The referral traffic above is a partial view: it only counts links people actually clicked.');
    const w = cf.words[0], p = cf.topPosts[0];
    if (p) o.ideas.push({ title: 'Answer ' + p.comp + "'s post", body: 'They posted "' + String(p.text).slice(0, 100) + '". Make our own version with a real Tritorc site photo and a number.' });
    if (w) o.ideas.push({ title: 'Own the word "' + w + '"', body: 'Competitors keep using it. Publish one short explainer or reel on it from our side.' });
    o.ideas.push({ title: 'Where we are', body: 'A map post of our GCC, India and Africa service bases and partners, ending with a question to buyers.' });
    if (!p && F1) (F1.ideas || []).slice(0, 2).forEach(i => o.ideas.unshift({ title: i.topic, body: i.evidence || 'Suggested from our own search and customer data.' }));
    o.ideas = o.ideas.slice(0, 3);
    return o;
  }
  async function aiJson(prompt) { // Groq first, then Claude
    let lastErr = null;
    if (C.groqKey) for (const m of [...new Set([C.groqModel, 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'].filter(Boolean))]) { try { return { txt: await groqCall(m, prompt), by: 'Groq (' + m + ')' }; } catch (e) { lastErr = e; } }
    const key = ctx.sec('claude', 'key');
    if (key) { try { const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: ctx.val('claude', 'model') || 'claude-sonnet-5-5', max_tokens: 1800, messages: [{ role: 'user', content: prompt }] }) }); const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'Claude answered ' + r.status); return { txt: (j.content || []).map(c => c.text || '').join(''), by: 'Claude' }; } catch (e) { lastErr = e; } }
    if (lastErr) throw lastErr; return null;
  }
  async function competitorPart(W, F1) {
    const cf = await ctx.cw.facts(W); cf.topPosts = cf.topPosts.filter(p => postText(p.text)); cf.recent = cf.recent.filter(p => postText(p.text)); let ref = null, refErr = '';
    try { ref = await referrals(W); } catch (e) { refErr = 'GA4 referral traffic (' + String(e.message).slice(0, 80) + ')'; }
    const local = cLocal(cf, ref, W, F1); let T2 = local, by = 'local', err = '';
    const prompt = 'You write PART 2 (competitor watch) of the marketing digest for Tritorc, an Indian maker of hydraulic torque wrenches and bolting tools. Use ONLY the facts in the JSON. Never invent posts, numbers, names or events; the news items are articles that mention a competitor, not posts by them; if a source is not connected or empty, say so plainly. Plain, direct, short sentences. If competitors show little or no activity, say that in one sentence and base the ideas on ourContext instead of inventing competitor moves; never suggest a post about missing data. When nothing happened ' + say.now + ', say so in one sentence, then still fill top, keywords, regions and backlinks from the recent items, each with its date and clearly marked as older than ' + say.now + '; never leave a section empty. Return ONLY JSON with keys: headline (2 to 3 sentences on what competitors did ' + say.now + ' and what it means for us), top (array of up to 5 objects {id, note}: id is the id of one post in topPosts, note is ONE sentence on why it is worth studying; do not repeat the post text, do not mention dates, and never invent an id), keywords (array of 2 to 4 short bullets on hashtags and words), regions (array of 2 to 4 short bullets on competitor moves in GCC, India and Africa; say plainly if none), backlinks (array of 2 to 4 short bullets using referrals and backlinks; do not call referral traffic a full backlink count), ideas (array of exactly 3 objects {title, body} for Tritorc content that answers what competitors did).' + span(W) + '\n\nFACTS:\n' + JSON.stringify({ week: W, competitors: cRows(cf), topPosts: cf.topPosts.map((p, i) => Object.assign({}, p, { id: i + 1, url: undefined, score: undefined })), hashtags: cf.hashtags, words: cf.words, regionHits: cf.regionHits, backlinks: cf.backlinks, mentions: cf.mentions, latestMentions: cf.latestMentions, recentItemsOlderThanThisWeek: cf.recent, recentWords: cf.recentWords, recentTags: cf.recentTags, recentRegionItems: cf.recentRegion, regionSearchRanks: cf.regionSerp, referrals: ref, socialConnected: cf.octoparse, scanErrors: cf.errors, ourContext: { topSearchQueries: ((F1 && F1.qs) || []).slice(0, 5).map(q => q.q), suggestedIdeas: ((F1 && F1.ideas) || []).map(i => i.topic), topCustomerTopics: ((F1 && F1.topics) || []).map(t => t.topic) } });
    try { const a = await aiJson(prompt); if (a) { const o = JSON.parse(a.txt.slice(a.txt.indexOf('{'), a.txt.lastIndexOf('}') + 1)), L = x => Array.isArray(x) && x.length ? x.map(String) : null, mapTop = arr => { const out = [], seenId = new Set(); for (const t of (Array.isArray(arr) ? arr : [])) { const id = +(t && t.id), p = cf.topPosts[id - 1]; if (!p || seenId.has(id)) continue; seenId.add(id); out.push(Object.assign(topItem(p), { note: String((t && t.note) || '').slice(0, 220) })); } return out.length ? out : null; }; T2 = { headline: o.headline || local.headline, top: mapTop(o.top) || local.top, keywords: L(o.keywords) || local.keywords, regions: L(o.regions) || local.regions, backlinks: L(o.backlinks) || local.backlinks, ideas: Array.isArray(o.ideas) && o.ideas.length ? o.ideas.slice(0, 3).map(i => ({ title: String(i.title || ''), body: String(i.body || '') })) : local.ideas }; by = a.by; if (!cf.topPosts.length) T2.top = local.top; if (!cf.hashtags.length && !cf.words.length) T2.keywords = local.keywords; if (!cf.regionHits.length) T2.regions = local.regions; else if (regBullets(cf).length) T2.regions = regBullets(cf).concat(T2.regions); if (!cf.topPosts.length) T2.ideas = T2.ideas.filter(i => !/men.?s day/i.test(i.title + i.body)); } } catch (e) { err = 'Competitor part wording by the engine (' + String(e.message).slice(0, 80) + ')'; }
    return { cf, ref, T2, by, err, miss: [refErr].filter(Boolean).concat(cf.errors.slice(0, 4)) };
  }
  async function build(at) {
    const W = period(at || Date.now()); say = W.week ? WEEK : SPAN;
    const F = await facts(W), local = localText(F); let T = local, mode = 'local', why = (C.groqKey || ctx.sec('claude', 'key')) ? '' : 'No Groq or Claude key is set, so the text was written locally.';
    try { const a = await aiText(F, local); if (a) { T = a; mode = a.by; } } catch (e) { why = 'The AI could not be used (' + String(e.message).slice(0, 100) + '), so the text was written locally.'; }
    let P2 = null; try { P2 = await competitorPart(W, F); } catch (e) { why += ' Competitor part failed: ' + String(e.message).slice(0, 100) + '.'; } if (P2 && P2.err) why = (why ? why + ' ' : '') + P2.err;
    const toList = x => (Array.isArray(x) ? x : String(x || '').split(/(?<=[.!?])\s+/)).map(s => String(s).trim()).filter(Boolean); T = Object.assign({}, T, { keywords: toList(T.keywords), regions: toList(T.regions) });
    const kind = W.days === 7 ? 'weekly ' : W.days >= 28 && W.days <= 31 ? 'monthly ' : '', subject = 'Tritorc ' + kind + 'digest and competitor watch: ' + nice(W.from) + ' to ' + nice(W.to), R = rows(F);
    const intro = 'Here is the Tritorc marketing digest for ' + nice(W.from, 1) + ' to ' + nice(W.to, 1) + ' ' + W.to.slice(0, 4) + ' (Search Console, GA4, Google Ads, ERP Next, Zendesk, Runo and our published content). It has two parts: Part 1 is ' + say.own + ', Part 2 is competitor watch.';
    const H = (n, t) => '<h3 style="margin:26px 0 8px;font-size:16px;color:#14161f">' + n + '. ' + esc(t) + '</h3>';
    const P = s => '<p style="margin:0 0 10px;line-height:1.55">' + esc(s) + '</p>', UL = a => '<ul style="margin:0;padding-left:20px;line-height:1.55">' + a.map(s => '<li style="margin-bottom:6px">' + esc(s) + '</li>').join('') + '</ul>';
    const th = 'style="text-align:left;padding:8px 10px;background:#f1f3f8;border-bottom:1px solid #dfe3ec;font-size:13px"', td = 'style="padding:8px 10px;border-bottom:1px solid #eceff5;font-size:13px;vertical-align:top"';
    const PART = t => '<h2 style="margin:34px 0 0;padding:10px 14px;background:#14161f;color:#fff;font-size:17px;border-radius:8px">' + esc(t) + '</h2>';
    const part2Html = P2 => {
      const T2 = Object.assign({}, P2.T2, { keywords: toList(P2.T2.keywords), regions: toList(P2.T2.regions), backlinks: toList(P2.T2.backlinks) }), cf = P2.cf, CR = cRows(cf), off = cf.comps.filter(c => !c.hasSite).map(c => c.name);
      let x = PART('Part 2: Competitor watch') + H(1, 'Headline') + P(T2.headline);
      x += H(2, 'Activity ' + say.now) + '<table style="border-collapse:collapse;width:100%"><tr><th ' + th + '>Competitor</th><th ' + th + '>Blog posts</th><th ' + th + '>Website pages</th><th ' + th + '>News, video and social</th><th ' + th + '>Best post</th></tr>' + CR.map(r => '<tr>' + r.map((c, i) => '<td ' + (i === 0 ? td.replace('font-size:13px', 'font-size:13px;font-weight:700') : td) + '>' + cellHtml(c) + '</td>').join('') + '</tr>').join('') + '</table>';
      x += H(3, 'Top posts worth studying') + '<ol style="margin:0;padding-left:20px;line-height:1.55">' + T2.top.map(s => { const u = s.url; return '<li style="margin-bottom:12px">' + (s.head ? '<div style="font-weight:700">' + esc(s.head) + '</div>' : '') + '<div>' + esc(s.text) + '</div>' + (s.note ? '<div style="color:#5f6675;margin-top:3px">' + esc(s.note) + '</div>' : '') + '</li>'; }).join('') + '</ol>';
      x += H(4, 'Keywords and hashtags') + UL(T2.keywords) + H(5, 'In our regions (GCC, India, Africa)') + UL(T2.regions) + H(6, 'Backlink activity') + UL(T2.backlinks);
      x += H(7, 'Three content ideas in response') + '<ol style="margin:0;padding-left:20px;line-height:1.55">' + T2.ideas.map(i => '<li style="margin-bottom:6px"><b>' + esc(i.title) + '</b><br>' + esc(i.body) + '</li>').join('') + '</ol>';
      return x;
    };
    const part2Text = P2 => {
      const T2 = P2.T2, k = toList(T2.keywords), g = toList(T2.regions), b = toList(T2.backlinks);
      return ['', '', 'PART 2: COMPETITOR WATCH', '', '1. Headline', T2.headline, '', '2. Activity ' + say.now, ...cRows(P2.cf).map(r => '- ' + r[0] + ' | blog: ' + flatCell(r[1]) + ' | pages: ' + flatCell(r[2]) + ' | news, video, social: ' + flatCell(r[3]) + ' | best post: ' + flatCell(r[4])), '', '3. Top posts worth studying', ...T2.top.map((s, i) => (i + 1) + '. ' + (s.head ? s.head + ': ' : '') + s.text + (s.note ? ' (' + s.note + ')' : '')), '', '4. Keywords and hashtags', ...k.map(s => '- ' + s), '', '5. In our regions (GCC, India, Africa)', ...g.map(s => '- ' + s), '', '6. Backlink activity', ...b.map(s => '- ' + s), '', '7. Three content ideas in response', ...T2.ideas.map((i, n) => (n + 1) + '. ' + i.title + ' - ' + i.body)];
    };
    const NOTES = F.notes.concat(P2 ? P2.miss : []);
    let h = '<div style="font:15px/1.5 Arial,Helvetica,sans-serif;color:#14161f;max-width:720px;margin:0 auto;padding:16px">' + P(C.greeting || 'Hi team,') + P(intro);
    h += PART('Part 1: ' + say.our) + H(1, 'Headline') + P(T.headline);
    h += H(2, 'Activity ' + say.now) + '<table style="border-collapse:collapse;width:100%"><tr><th ' + th + '>Measure</th><th ' + th + '>' + say.col + '</th><th ' + th + '>' + say.prev + '</th><th ' + th + '>Change</th><th ' + th + '>Note</th></tr>' + R.map(r => '<tr>' + r.map((c, i) => '<td ' + (i === 1 ? td.replace('font-size:13px', 'font-size:13px;font-weight:700') : td) + '>' + esc(c) + '</td>').join('') + '</tr>').join('') + '</table>' + '<p style="margin:8px 0 0;font-size:12px;color:#5f6675">' + (W.week ? 'Weeks run Monday to Sunday.' : 'Compared with ' + niceDate(W.pFrom) + ' to ' + niceDate(W.pTo) + '.') + ' Search Console data can lag by two to three days, so the latest days may still rise.</p>';
    h += H(3, 'Top items worth studying') + '<ol style="margin:0;padding-left:20px;line-height:1.55">' + T.top.map(s => '<li style="margin-bottom:6px">' + esc(s) + '</li>').join('') + '</ol>';
    h += H(4, 'Keywords and topics') + UL(T.keywords);
    h += H(5, 'In our regions (GCC, India, Africa)') + UL(T.regions);
    h += H(6, 'Three content ideas ' + say.next + '') + '<ol style="margin:0;padding-left:20px;line-height:1.55">' + T.ideas.map(i => '<li style="margin-bottom:6px"><b>' + esc(i.title) + '</b><br>' + esc(i.body) + '</li>').join('') + '</ol>';
    if (P2) h += part2Html(P2);
    h += '<p style="margin:22px 0 0;font-size:12px;color:#5f6675">' + (C.enabled ? 'Sent automatically by the Tritorc Content Engine ' + describe(C.schedule).replace(/^./, c => c.toLowerCase()) : 'Sent by the Tritorc Content Engine') + '.</p></div>';
    const text = [C.greeting || 'Hi team,', '', intro, '', 'PART 1: ' + say.our.toUpperCase(), '', '1. Headline', T.headline, '', '2. Activity ' + say.now, ...R.map(r => '- ' + r[0] + ': ' + r[1] + (r[2] !== '-' ? ' (previous ' + r[2] + ', ' + r[3] + ')' : '') + (r[4] ? ' - ' + r[4] : '')), '', '3. Top items worth studying', ...T.top.map((s, i) => (i + 1) + '. ' + s), '', '4. Keywords and topics', ...T.keywords.map(s => '- ' + s), '', '5. In our regions (GCC, India, Africa)', ...T.regions.map(s => '- ' + s), '', '6. Three content ideas ' + say.next + '', ...T.ideas.map((i, k) => (k + 1) + '. ' + i.title + ' - ' + i.body), ...(P2 ? part2Text(P2) : [])].join('\n');
    return { subject, html: h, text, mode, note: why, missing: NOTES, week: W };
  }

  /* ---------- sending ---------- */
  const b64 = s => Buffer.from(s, 'utf8').toString('base64'), wrap = s => s.replace(/(.{76})/g, '$1\r\n');
  const mime = o => { const bd = 'ce' + Date.now().toString(36); return ['From: ' + (o.fromName ? '=?UTF-8?B?' + b64(o.fromName) + '?= ' : '') + '<' + o.from + '>', 'To: ' + o.to.join(', '), 'Subject: =?UTF-8?B?' + b64(o.subject) + '?=', 'Date: ' + new Date().toUTCString(), 'MIME-Version: 1.0', 'Content-Type: multipart/alternative; boundary="' + bd + '"', '', '--' + bd, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(o.text)), '--' + bd, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(o.html)), '--' + bd + '--', ''].join('\r\n'); };
  async function smtpSend(o) {
    const S = smtpCfg(), port = +S.port || 465; let sock = port === 465 ? tls.connect({ host: S.host, port, servername: net.isIP(S.host) ? undefined : S.host }) : net.connect({ host: S.host, port }), buf = '', waiting = null;
    const attach = s => { s.on('data', d => { buf += d.toString(); if (waiting) { const w = waiting; waiting = null; w(); } }); };
    attach(sock);
    const read = () => new Promise((res, rej) => { const tm = setTimeout(() => rej(new Error('SMTP server did not answer')), 25000); sock.once('error', rej); const chk = () => { const L = buf.split('\r\n'); if (L.length > 1 && /^\d{3} /.test(L[L.length - 2])) { clearTimeout(tm); const r = buf; buf = ''; res(r); } else waiting = chk; }; chk(); });
    const cmd = async (line, ok) => { if (line != null) sock.write(line + '\r\n'); const r = await read(); if (!r.startsWith(ok)) throw new Error('SMTP: ' + r.trim().split('\r\n').pop().slice(0, 120)); return r; };
    try {
      await cmd(null, '220'); let r = await cmd('EHLO content-engine', '250');
      if (port !== 465) { await cmd('STARTTLS', '220'); sock.removeAllListeners('data'); sock = tls.connect({ socket: sock, servername: net.isIP(S.host) ? undefined : S.host }); buf = ''; attach(sock); await cmd('EHLO content-engine', '250'); }
      if (S.user) { await cmd('AUTH LOGIN', '334'); await cmd(b64(S.user), '334'); await cmd(b64(S.pass), '235'); }
      await cmd('MAIL FROM:<' + o.from + '>', '250'); for (const t of o.to) await cmd('RCPT TO:<' + t + '>', '25');
      await cmd('DATA', '354'); await cmd(mime(o).replace(/\r\n\./g, '\r\n..') + '\r\n.', '250'); try { sock.write('QUIT\r\n'); } catch { }
    } finally { try { sock.destroy(); } catch { } }
  }
  async function brevoSend(o) {
    const r = await fetch('https://api.brevo.com/v3/smtp/email', { method: 'POST', headers: { 'api-key': C.brevoKey, 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ sender: { email: o.from, name: o.fromName || undefined }, to: o.to.map(email => ({ email })), subject: o.subject, htmlContent: o.html, textContent: o.text }) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('Brevo: ' + (j.message || r.status));
  }
  const smtpCfg = () => C.provider === 'outlook' ? { host: 'smtp.office365.com', port: 587, user: C.smtp.user || C.fromEmail, pass: C.smtp.pass } : C.smtp;
  function ready() { if (!C.fromEmail) return 'Set the From address first.'; if (C.provider === 'outlook') return C.smtp.pass ? '' : 'Type the Outlook password (or app password) first.'; if (C.provider === 'smtp') return C.smtp.host ? '' : 'Set the SMTP host first.'; return C.brevoKey ? '' : 'Set the Brevo API key first.'; }
  async function deliver(to, mail, kind) {
    const bad = ready(); if (bad) throw new Error(bad);
    const o = { from: C.fromEmail, fromName: C.fromName, to, subject: mail.subject, html: mail.html, text: mail.text };
    try { C.provider === 'brevo' ? await brevoSend(o) : await smtpSend(o); C.log.unshift({ at: new Date().toISOString(), kind, to: to.length + ' recipient' + (to.length > 1 ? 's' : ''), ok: true, mode: mail.mode }); }
    catch (e) { e.message = e.message || (e.errors && e.errors[0] && (e.errors[0].message || e.errors[0].code)) || e.code || 'Could not connect to the mail server'; C.log.unshift({ at: new Date().toISOString(), kind, to: to.length + ' recipient' + (to.length > 1 ? 's' : ''), ok: false, error: e.message }); C.log = C.log.slice(0, 30); save(); throw e; }
    C.log = C.log.slice(0, 30); save();
  }

  /* ---------- schedule (a missed e-mail still goes out up to 4 hours late; a failed one is tried again every 30 minutes in that time) ---------- */
  let PV = rd('digest-preview.json', null), busy = false, waitUntil = 0;
  const fresh = () => PV && PV.key === period(Date.now()).key && Date.now() - PV.builtMs < 12 * 3600000 ? PV.mail : null;
  async function tick() {
    if (busy || Date.now() < waitUntil || !C.enabled || !C.recipients.length || ready()) return;
    const slot = dueSlot(C.schedule, new Date(), C.scheduleAt, 4 * 3600000); if (slot == null) return;
    const key = new Date(slot).toISOString(); if (C.lastSlot === key) return;
    busy = true; C.lastSlot = key; save();
    try { await deliver(C.recipients, await build(slot), 'scheduled'); console.log('summary email sent to ' + C.recipients.length); } catch (e) { console.log('summary email failed: ' + e.message); C.lastSlot = ''; waitUntil = Date.now() + 1800000; save(); } finally { busy = false; }
  }
  setInterval(() => tick().catch(() => { }), 60000);

  setTimeout(() => ctx.cw.scan(false).catch(() => { }), 30000); setInterval(() => ctx.cw.scan(false).catch(() => { }), 3600000);
  const view = () => { const next = C.enabled ? nextSlot(C.schedule, new Date()) : null; return ({ enabled: C.enabled, recipients: C.recipients, greeting: C.greeting, provider: C.provider, fromEmail: C.fromEmail, fromName: C.fromName, hasBrevoKey: !!C.brevoKey, smtp: { host: C.smtp.host, port: C.smtp.port, user: C.smtp.user, hasPass: !!C.smtp.pass }, hasClaudeKey: !!ctx.sec('claude', 'key'), hasGroqKey: !!C.groqKey, groqModel: C.groqModel, log: C.log.slice(0, 10), schedule: C.schedule, when: describe(C.schedule), covers: describeDates(C.schedule), next: next == null ? null : slotText(next), nextCovers: next == null ? null : (p => niceDate(p.from) + ' to ' + niceDate(p.to))(period(next)), today: today(new Date()) }); };
  const EM = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
  async function route(req, res, p, M) {
    if (p === '/digest/config' && M === 'GET') return send(res, 200, view()), true;
    if (p === '/digest/config' && M === 'PUT') {
      const b = await readBody(req), turnOn = b.enabled != null && !!b.enabled && !C.enabled; let plan = null;
      if (b.schedule) { try { plan = cleanSchedule(Object.assign({}, b.schedule, { on: true }), new Date()); } catch (e) { if (b.enabled !== false && !['freq', 'date', 'time', 'range', 'from', 'to'].every(k => (b.schedule[k] || '') === (C.schedule[k] || ''))) return send(res, 400, { error: e.message }), true; } }
      if (b.recipients != null) { const r = [...new Set((Array.isArray(b.recipients) ? b.recipients : String(b.recipients).split(/[\s,;]+/)).map(x => String(x).trim().toLowerCase()).filter(Boolean))], badOne = r.find(x => !EM.test(x)); if (badOne) return send(res, 400, { error: 'Not a valid e-mail address: ' + badOne }), true; C.recipients = r; }
      ['enabled'].forEach(k => { if (b[k] != null) C[k] = !!b[k]; });
      ['greeting', 'fromName'].forEach(k => { if (b[k] != null) C[k] = String(b[k]).slice(0, 120); });
      if (b.fromEmail != null) { const f = String(b.fromEmail).trim(); if (f && !EM.test(f)) return send(res, 400, { error: 'The From address is not valid.' }), true; C.fromEmail = f; }
      if (['brevo', 'smtp', 'outlook'].includes(b.provider)) C.provider = b.provider;
      if (b.groqKey) C.groqKey = String(b.groqKey).trim(); if (b.groqModel) C.groqModel = String(b.groqModel).trim();
      if (b.brevoKey) C.brevoKey = String(b.brevoKey).trim();
      if (b.smtp) { const s = b.smtp; if (s.host != null) C.smtp.host = String(s.host).trim(); if (s.port) C.smtp.port = +s.port || 465; if (s.user != null) C.smtp.user = String(s.user).trim(); if (s.pass) C.smtp.pass = String(s.pass); }
      if (plan && JSON.stringify(plan) !== JSON.stringify(C.schedule)) { C.schedule = plan; C.scheduleAt = Date.now(); } else if (turnOn) C.scheduleAt = Date.now(); // a time that has already passed never sends at once
      save(); return send(res, 200, view()), true;
    }
    if (p === '/digest/models' && M === 'GET') { if (!C.groqKey) return send(res, 400, { error: 'Save the Groq key first.' }), true; const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + C.groqKey } }), j = await r.json().catch(() => ({})); if (!r.ok) return send(res, 400, { error: 'Groq: ' + ((j.error && j.error.message) || r.status) }), true; return send(res, 200, (j.data || []).map(x => x.id).filter(x => !/whisper|orpheus|guard|tts|allam/i.test(x)).sort()), true; }
    if (p === '/digest/competitors' && M === 'GET') return send(res, 200, ctx.cw.view()), true;
    if (p === '/digest/competitors' && M === 'PUT') return send(res, 200, ctx.cw.setCfg(await readBody(req))), true;
    if (p === '/digest/competitors/scan' && M === 'POST') { const b0 = await readBody(req); try { await ctx.cw.scan(true, !!(b0 && b0.serp)); } catch (e) { return send(res, 400, { error: e.message }), true; } return send(res, 200, ctx.cw.view()), true; }
    if (p === '/digest/serp/test' && M === 'GET') { try { return send(res, 200, await ctx.cw.serpAccount()), true; } catch (e) { return send(res, 400, { error: e.message }), true; } }
    if (p === '/digest/octoparse/test' && M === 'POST') { const b = await readBody(req); try { return send(res, 200, await ctx.cw.testOctoparse(String(b.taskId || '').trim())), true; } catch (e) { return send(res, 400, { error: e.message }), true; } }
    if (p === '/digest/preview/last' && M === 'GET') return send(res, 200, PV ? PV.view : {}), true;
    if (p === '/digest/preview' && M === 'POST') { const m = await build(); const view = { at: new Date().toISOString(), from: (C.fromName ? C.fromName + ' ' : '') + '<' + (C.fromEmail || 'not set') + '>', to: C.recipients, subject: m.subject, html: m.html, mode: m.mode, note: m.note, missing: m.missing }; PV = { builtMs: Date.now(), key: m.week.key, mail: m, view }; wr('digest-preview.json', PV); return send(res, 200, view), true; }
    if (p === '/digest/send-test' && M === 'POST') {
      const b = await readBody(req), to = String(b.to || '').trim().toLowerCase(); if (!EM.test(to)) return send(res, 400, { error: 'Type the address to send the test to.' }), true;
      const m = Object.assign({}, fresh() || await build()); m.subject = '[TEST] ' + m.subject; try { await deliver([to], m, 'test'); } catch (e) { return send(res, 400, { error: e.message }), true; }
      return send(res, 200, { ok: true, mode: m.mode, note: m.note, to }), true;
    }
    if (p === '/digest/send-now' && M === 'POST') {
      if (!C.recipients.length) return send(res, 400, { error: 'Add at least one recipient first.' }), true;
      const m = fresh() || await build(); try { await deliver(C.recipients, m, 'manual'); } catch (e) { return send(res, 400, { error: e.message }), true; }
      return send(res, 200, { ok: true, mode: m.mode, note: m.note, count: C.recipients.length }), true;
    }
    return false;
  }
  // used for the sign-in codes: same mailbox as the summary email, but not written to its log
  const sendMail = (to, m) => { const o = { from: C.fromEmail, fromName: 'TRITORC', to: [to], subject: m.subject, html: m.html, text: m.text }; return C.provider === 'brevo' ? brevoSend(o) : smtpSend(o); };
  return { route, cw: ctx.cw, mailReady: () => !ready(), sendMail };
};
