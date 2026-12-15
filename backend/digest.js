'use strict';
/* Weekly digest e-mail: builds the Monday e-mail from live data, sends it by Brevo or SMTP, runs on a schedule (Monday 08:00 IST). */
const net = require('net'), tls = require('tls');

module.exports = function (ctx) {
  const { rd, wr, send, readBody } = ctx;
  ctx.cw = require('./compwatch.js')({ rd, wr });
  const DEF = { enabled: false, recipients: [], greeting: 'Hi team,', provider: 'outlook', groqKey: '', groqModel: 'openai/gpt-oss-120b', fromEmail: '', fromName: 'Tritorc Content Engine', brevoKey: '', smtp: { host: '', port: 465, user: '', pass: '' }, lastSentWeek: '', log: [] };
  let C = Object.assign({}, DEF, rd('digest.json', {})); C.smtp = Object.assign({}, DEF.smtp, C.smtp || {});
  const save = () => wr('digest.json', C);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const IST = () => new Date(Date.now() + 19800000), iso = d => d.toISOString().slice(0, 10);
  const addDays = (s, n) => iso(new Date(Date.parse(s + 'T00:00:00Z') + n * 864e5));
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'], DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const nice = (s, wd) => { const d = new Date(s + 'T00:00:00Z'); return (wd ? DAY[d.getUTCDay()] + ' ' : '') + d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; };
  const inr = n => n >= 1e7 ? 'Rs ' + (n / 1e7).toFixed(2) + ' Cr' : n >= 1e5 ? 'Rs ' + (n / 1e5).toFixed(2) + ' L' : 'Rs ' + Math.round(n || 0).toLocaleString('en-IN');
  const num = n => Math.round(n || 0).toLocaleString('en-IN');
  const sum = a => (a || []).reduce((s, x) => s + (x.v || 0), 0);
  const inRange = (d, f, t) => d >= f && d <= t;

  function weekRange() { // the last full Monday to Sunday, in IST
    const n = IST(), today = iso(n), dow = (n.getUTCDay() + 6) % 7, thisMon = addDays(today, -dow), from = addDays(thisMon, -7), to = addDays(thisMon, -1);
    return { from, to, pFrom: addDays(from, -7), pTo: addDays(from, -1), d30: addDays(to, -29), key: from };
  }

  /* ---------- gather the facts ---------- */
  async function facts() {
    const W = weekRange(), db = ctx.DB(), F = { week: W, notes: [] };
    const t = async (name, fn) => { try { try { return await fn(); } catch (e) { if (!/429/.test(e.message)) throw e; for (let k = 0; k < 3; k++) { await new Promise(r => setTimeout(r, 12000)); try { return await fn(); } catch (e2) { if (!/429/.test(e2.message) || k === 2) throw e2; } } } } catch (e) { F.notes.push(name + ' (' + String(e.message).slice(0, 80) + ')'); return null; } };
    const [search, qs, pgs, sales, orders, leads, ads, zd, runo] = await Promise.all([
      t('Search Console clicks', async () => { const [a, b, c] = await Promise.all([ctx.gscSeries('clicks', W.from, W.to, 'day'), ctx.gscSeries('clicks', W.pFrom, W.pTo, 'day'), ctx.gscSeries('clicks', W.d30, W.to, 'day')]); return { v: sum(a), prev: sum(b), d30: sum(c) }; }),
      t('Search Console queries', async () => (await ctx.gscRows('query', W.from, W.to, 8)).map(r => ({ q: r.keys[0], clicks: r.clicks, impr: r.impressions, pos: Math.round(r.position * 10) / 10 }))),
      t('Search Console pages', async () => (await ctx.gscRows('page', W.from, W.to, 5)).map(r => ({ url: r.keys[0], clicks: r.clicks }))),
      t('ERP Next sales', async () => { const [a, b, c] = await Promise.all([ctx.erpSalesSeries(W.from, W.to, 'day'), ctx.erpSalesSeries(W.pFrom, W.pTo, 'day'), ctx.erpSalesSeries(W.d30, W.to, 'day')]); return { v: sum(a), prev: sum(b), d30: sum(c) }; }),
      t('ERP Next large orders', async () => { const j = await ctx.erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(['name', 'customer', 'posting_date', 'net_total']), filters: JSON.stringify([['docstatus', '=', 1], ['posting_date', '>=', W.from], ['posting_date', '<=', W.to], ['net_total', '>=', 500000]]), order_by: 'net_total desc', limit_page_length: 5 }); return (j.data || []).map(i => ({ customer: i.customer, total: i.net_total, date: i.posting_date })); }),
      t('GA4 leads', async () => { const [a, b, c] = await Promise.all([ctx.ga4Leads(W.from, W.to, 'day'), ctx.ga4Leads(W.pFrom, W.pTo, 'day'), ctx.ga4Leads(W.d30, W.to, 'day')]); return { v: sum(a), prev: sum(b), d30: sum(c) }; }),
      t('Google Ads', async () => { const g = await ctx.googleAds(30), by = (g.byDay || []).map(x => Array.isArray(x) ? { d: x[0], c: +(x[1] && x[1].cost != null ? x[1].cost : x[1]) || 0 } : { d: x.d || x.date, c: +(x.cost != null ? x.cost : x.c) || 0 }); const cost = (f, to) => by.filter(x => inRange(x.d, f, to)).reduce((s, x) => s + x.c, 0); return { v: cost(W.from, W.to), prev: cost(W.pFrom, W.pTo), d30: g.totals.cost, clicks30: g.totals.clicks, leads30: g.totals.leads, camps: (g.campaigns || []).slice().sort((a, b) => b.cost - a.cost).slice(0, 3).map(c => ({ name: c.name, cost: c.cost, clicks: c.clicks, leads: c.leads })) }; }),
      t('Zendesk', async () => { await ctx.zdSeries('2000-01-01', '2999-01-01', 'day'); const d = ctx.zdDates(); return { v: d.filter(x => inRange(x, W.from, W.to)).length, prev: d.filter(x => inRange(x, W.pFrom, W.pTo)).length, d30: d.filter(x => inRange(x, W.d30, W.to)).length }; }),
      t('Runo calls', async () => { const r = await ctx.runoCalls(), L = r.list || [], wk = L.filter(x => inRange(x.d, W.from, W.to)), pv = L.filter(x => inRange(x.d, W.pFrom, W.pTo)), reg = {}; wk.forEach(x => { if (x.du > 0) reg[x.rg || 'Other'] = (reg[x.rg || 'Other'] || 0) + 1; }); return { v: wk.length, ans: wk.filter(x => x.du > 0).length, prev: pv.length, prevAns: pv.filter(x => x.du > 0).length, regions: Object.entries(reg).sort((a, b) => b[1] - a[1]) }; })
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
    const R = [], add = (label, v, p, fmt, note) => R.push([label, fmt(v), p == null ? '-' : fmt(p), p == null ? '' : chg(v, p), note || '']);
    if (F.search) add('Google search clicks (tritorc.com)', F.search.v, F.search.prev, num, F.search.d30 ? 'last 30 days: ' + num(F.search.d30) : '');
    if (F.leads) add('Website leads (GA4 form and call events)', F.leads.v, F.leads.prev, num, 'last 30 days: ' + num(F.leads.d30));
    if (F.sales) add('Sales invoiced (ERP Next)', F.sales.v, F.sales.prev, inr, 'last 30 days: ' + inr(F.sales.d30));
    if (F.ads) add('Google Ads spend', F.ads.v, F.ads.prev, inr, 'last 30 days: ' + inr(F.ads.d30) + ', ' + num(F.ads.clicks30) + ' clicks, ' + num(F.ads.leads30) + ' leads');
    if (F.zd) add('Zendesk conversations', F.zd.v, F.zd.prev, num, 'last 30 days: ' + num(F.zd.d30));
    if (F.runo) add('Phone calls (Runo), answered', F.runo.ans, F.runo.prevAns, num, num(F.runo.v) + ' calls in total, ' + num(F.runo.v - F.runo.ans) + ' unanswered');
    if (F.content) add('Pieces published (website, Facebook, Meta ads)', F.content.v, F.content.prev, num, 'last 30 days: ' + num(F.content.d30));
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
    out.headline = m ? 'The biggest move of the week: ' + m[0].toLowerCase() + ' ' + (m[1] >= m[2] ? 'rose' : 'fell') + ' ' + Math.abs(Math.round((m[1] - m[2]) / m[2] * 100)) + '% against the week before.' + (F.orders && F.orders.length ? ' The largest order was ' + F.orders[0].customer + ' at ' + inr(F.orders[0].total) + '.' : '') : 'Not enough comparable data this week to call a single headline.';
    if (F.pgs && F.pgs[0]) out.top.push('Our top page by search clicks: ' + (F.pgs[0].url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/$/, '') || 'the homepage') + ' with ' + num(F.pgs[0].clicks) + ' clicks.');
    if (F.qs && F.qs[0]) out.top.push('Top search query: "' + F.qs[0].q + '" with ' + num(F.qs[0].clicks) + ' clicks at average position ' + F.qs[0].pos + '.');
    (F.orders || []).slice(0, 2).forEach(o => out.top.push('Large order: ' + o.customer + ', ' + inr(o.total) + ' on ' + nice(o.date) + '.'));
    if (F.ads && F.ads.camps[0]) out.top.push('Biggest Google Ads campaign by spend over 30 days: ' + F.ads.camps[0].name + ', ' + inr(F.ads.camps[0].cost) + ', ' + num(F.ads.camps[0].clicks) + ' clicks, ' + num(F.ads.camps[0].leads) + ' leads.');
    if (F.content && F.content.items[0]) out.top.push('Published this week: ' + F.content.items[0].title + ' (' + F.content.items[0].channel + ').');
    if (F.topics[0]) out.top.push('Most asked customer topic: ' + F.topics[0].topic + ' (' + F.topics[0].count + ').');
    out.keywords = (F.qs && F.qs.length ? 'Top search words this week: ' + F.qs.slice(0, 6).map(q => '"' + q.q + '"').join(', ') + '. ' : '') + (F.topics.length ? 'Customers asked most about: ' + F.topics.map(t => t.topic.replace(/\s*\(.*$/, '')).join('; ') + '. ' : '') + (F.comp.posts30 ? 'Competitor blog posts seen in the last 30 days: ' + F.comp.posts30 + '.' : 'No new competitor blog posts found in the last 30 days.');
    { const R = F.regions, bits = []; if (R.sales && R.sales.length) bits.push('Sales invoiced this week by territory: ' + R.sales.map(x => x[0] + ' ' + inr(x[1])).join(', ') + '.'); if (R.runoWeek) bits.push('Answered phone calls this week by region: ' + R.runoWeek.slice(0, 6).map(x => x[0] + ' ' + x[1]).join(', ') + '.'); else if (R.runo30.length) bits.push('Phone calls by region over the last 30 days (this week alone was not readable): ' + R.runo30.map(x => x[0] + ' ' + x[1]).join(', ') + '.'); if (R.adsByRegion.length) bits.push('Regional Google Ads campaigns over 30 days: ' + R.adsByRegion.map(c => c.name + ' (' + inr(c.cost) + ', ' + c.leads + ' leads)').join('; ') + '.'); out.regions = bits.length ? bits.join(' ') : 'No regional breakdown could be read this week.'; }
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
  async function aiText(F, local) { // Groq first, then Claude; the numbers stay as computed
    const prompt = 'You write the Monday marketing digest for Tritorc, an Indian maker of hydraulic torque wrenches and bolting tools. Use ONLY the facts in the JSON. Never invent numbers, names or events. Keep every money amount exactly in the Rs, L and Cr style given and never convert units. Plain, direct, short sentences, no hype. Return ONLY JSON with keys: headline (2 to 3 sentences on what changed this week and why it matters), top (array of up to 5 short strings, each one notable item with why it is worth studying, in this order of the facts: pages, queries, orders, campaigns, content, topics), keywords (array of 3 to 5 short bullet strings, one fact per bullet: search words, customer topics, competitor activity), regions (array of 3 to 5 short bullet strings, one per region or fact, e.g. one for GCC, one for India sales by territory with at most the top 3 territories, one for Africa, one for regional ads; use regionData: sales by territory, calls by region, regional ad campaigns; use whatever is present, state the period of each figure exactly as its key says, and do not say data is missing if any part of regionData has values), ideas (array of exactly 3 objects {title, body} for content Tritorc should make next week, using the suggested ideas and the data).\n\nFACTS:\n' + JSON.stringify({ week: F.week, rows: rows(F), queries: F.qs, pages: F.pgs, orders: F.orders, ads: F.ads && F.ads.camps, regionData: { callsByRegionThisWeek: F.regions.runoWeek, callsByRegionLast30DaysNotThisWeek: F.regions.runoWeek ? null : F.regions.runo30, salesInvoicedThisWeekByTerritory: (F.regions.sales || []).map(x => [x[0], inr(x[1])]), regionalGoogleAdsCampaignsLast30Days: F.regions.adsByRegion.map(c => ({ name: c.name, spend: inr(c.cost), leads: c.leads })) }, content: F.content, topics: F.topics, competitors: F.comp, suggestedIdeas: F.ideas });
    let lastErr = null;
    if (C.groqKey) for (const m of [...new Set([C.groqModel, 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'].filter(Boolean))]) { try { const t = parseAI(await groqCall(m, prompt), local); t.by = 'Groq (' + m + ')'; return t; } catch (e) { lastErr = e; } }
    const key = ctx.sec('claude', 'key');
    if (key) { try {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: ctx.val('claude', 'model') || 'claude-sonnet-5-5', max_tokens: 1800, messages: [{ role: 'user', content: prompt }] }) });
      const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || 'Claude answered ' + r.status);
      const t = parseAI((j.content || []).map(c => c.text || '').join(''), local); t.by = 'Claude'; return t; } catch (e) { lastErr = e; } }
    if (lastErr) throw lastErr; return null;
  }

