'use strict';
/* Recommendations built from the document library plus live data. No AI key needed:
   every line is either text from a library document or a number from a connected source.
   - Tritorc documents (segments, industries, applications, catalogs) say WHAT is true: problems, methods, content angles.
   - Reading material (sales and marketing books, cheat sheets) says HOW to write for a channel.
   - Search Console, customer questions, competitors and the published list say WHAT TO PUBLISH FIRST. */
module.exports = function (ctx) {
  const { send, getDB, LIB } = ctx;
  const LABEL = { 'torque-wrench': 'Hydraulic torque wrenches', 'bolt-tensioner': 'Bolt tensioners', 'tube-expander': 'Tube expanders', 'line-boring': 'Onsite machining', 'flange': 'Flange management', 'hot-tap': 'Hot tapping', 'calibration': 'Calibration services', 'pipe-cutting': 'Pipe cutting and bevelling', 'bolt-heating': 'Bolt heating', 'wind-bolting': 'Wind turbine bolting' };
  /* wider than the catalogue tags, because content angles are written in plain words */
  const TKX = {
    'torque-wrench': /torque|wrench|preload|bolt load|tighten|bolting/g, 'bolt-tensioner': /tension/g, 'tube-expander': /\btubes?\b|retub|exchanger|expander|expansion/g,
    'line-boring': /line bor|boring|machin|milling|flange fac|face restor|facing|seats?\b/g, 'flange': /flange|gasket|joint integrity|zero[- ]leak|leak/g,
    'hot-tap': /hot tap|line stop|live[- ]line|online leak|leak seal/g, 'calibration': /calibrat/g, 'pipe-cutting': /cold cut|bevel|pipe cut|casing cut/g,
    'bolt-heating': /bolt heat|induction/g, 'wind-bolting': /\bwind\b|tower|foundation/g
  };
  const METHOD_TK = new Set(['hot-tap', 'tube-expander', 'line-boring', 'pipe-cutting', 'torque-wrench', 'bolt-tensioner', 'bolt-heating']);
  const STOP = new Set('the and for with from that this these those have has had will would could should into out over under after before while about across per via using used use your you our they them their can does not than then what when which who how why are was were been being its it is be to of in on at as by or an a if so we us up any all more most some such only also just very'.split(' '));
  const stem = w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  const toks = s => String(s || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !STOP.has(w)).map(stem);
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const jac = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.max(1, a.size + b.size - n); };
  const overlap = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n; };
  const tksOf = s => { s = String(s || '').toLowerCase(); const r = []; for (const [k, re] of Object.entries(TKX)) { const m = s.match(re); if (m) r.push([k, m.length]); } return r.sort((a, b) => b[1] - a[1]).map(x => x[0]); };
  const FOOT = /Tritorc (?:Content|Industry|Application) Library\s*[–-][^\n]*/g;
  const NEXT = /\n\s*\d{1,2}\.\s+[A-Z]/;
  const cut = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + ' …' : s);
  const nice = n => n.replace(/\.pdf$/i, '').replace(/^\d+_/, '').replace(/_/g, ' ');

  /* ---------- search over library text (BM25 on ~700 character passages) ---------- */
  function chunks(t) {
    t = t.replace(/\s+/g, ' ').trim(); const out = []; let i = 0;
    while (i < t.length) { let e = Math.min(t.length, i + 700); if (e < t.length) { const k = t.lastIndexOf('. ', e); if (k > i + 350) e = k + 1; } out.push(t.slice(i, e).trim()); if (e >= t.length) break; i = Math.max(e - 80, i + 1); }
    return out;
  }
  function buildIndex(items) {
    const ch = [], df = new Map();
    for (const it of items) for (const t of chunks(it.text)) { const tk = toks(t), tf = new Map(); tk.forEach(w => tf.set(w, (tf.get(w) || 0) + 1)); ch.push({ doc: it.doc, text: t, tf, len: tk.length }); tf.forEach((_, w) => df.set(w, (df.get(w) || 0) + 1)); }
    return { ch, df, N: ch.length, avg: ch.reduce((a, c) => a + c.len, 0) / Math.max(1, ch.length) };
  }
  function search(ix, q, { n = 3, filter } = {}) {
    const qt = [...new Set(Array.isArray(q) ? q : toks(q))]; if (!qt.length) return [];
    const need = Math.min(2, qt.length), res = [];
    for (const c of ix.ch) {
      if (filter && !filter(c.doc)) continue; let s = 0, hit = 0;
      for (const w of qt) { const f = c.tf.get(w); if (!f) continue; hit++; const d = ix.df.get(w); s += Math.log(1 + (ix.N - d + .5) / (d + .5)) * f * 2.4 / (f + 1.4 * (.25 + .75 * c.len / ix.avg)); }
      if (hit >= need) res.push({ c, s, hit, qt });
    }
    res.sort((a, b) => b.s - a.s); const seen = new Set(), out = [];
    for (const r of res) { if (seen.has(r.c.doc._id)) continue; seen.add(r.c.doc._id); out.push(r); if (out.length >= n) break; }
    return out;
  }
  function snip(text, qt, max = 300) {
    const low = text.toLowerCase(); let p = -1; for (const w of qt) { const i = low.indexOf(w); if (i >= 0 && (p < 0 || i < p)) p = i; }
    let s = Math.max(0, (p < 0 ? 0 : p) - 60); if (s > 0) { const sp = text.indexOf(' ', s); if (sp > 0 && sp < s + 30) s = sp + 1; }
    let e = Math.min(text.length, s + max); const ee = text.lastIndexOf(' ', e); if (e < text.length && ee > s + 100) e = ee;
    return (s > 0 ? '… ' : '') + text.slice(s, e).trim() + (e < text.length ? ' …' : '');
  }
  let FILE_OK = new Set(); const ok = id => (id && FILE_OK.has(id) ? id : ''); /* link a document only when its file is on this server */
  const hit = r => ({ docId: ok(r.c.doc._id), doc: nice(r.c.doc.name), folder: r.c.doc.folder, snippet: snip(r.c.text, r.qt), score: +r.s.toFixed(1) });

  /* ---------- reading the Tritorc documents ---------- */
  const bullets = s => {
    const out = []; let cur = null;
    for (const raw of s.replace(FOOT, '').split('\n')) { const l = raw.trim(); if (!l) continue; if (/^[•·▪]\s*/.test(l)) { if (cur) out.push(cur); cur = l.replace(/^[•·▪]\s*/, ''); } else if (cur) cur += ' ' + l; }
    if (cur) out.push(cur); return out.map(clean).filter(x => x.length > 12);
  };
  const between = (t, a, b) => { const m = t.match(a); if (!m) return ''; const rest = t.slice(m.index + m[0].length), j = b ? rest.search(b) : -1; return j < 0 ? rest : rest.slice(0, j); };
  const pairs = (t, a, b) => { const out = []; const re = new RegExp(a + '\\s*([\\s\\S]*?)\\s*' + b + '\\s*([\\s\\S]*?)(?=\\n\\s*' + a + '|\\n\\s*\\d{1,2}\\.\\s+[A-Z]|$)', 'g'); let m; while ((m = re.exec(t.replace(FOOT, '')))) out.push([clean(m[1]), clean(m[2])]); return out; };
  const maskAngles = t => t.replace(/(Content angles[^\n]*\n)[\s\S]*?(?=\n\s*\d{1,2}\.\s+[A-Z]|\n\s*(Industry vocabulary|Words and phrases)|$)/g, '').replace(/Content angles for the engine[\s\S]*?(?=\n\s*\d{1,2}\.\s+[A-Z]|$)/g, '').replace(/\n\s*\d{1,2}\.\s+(How competitors approach|What competitors emphasi[sz]e)[^\n]*\n[\s\S]*?(?=\n\s*\d{1,2}\.\s+[A-Z]|$)/g, '\n');

  function parseSegment(d) {
    const t = d.text.replace(FOOT, ''), H = ['Fears and Worries', 'Pain Points and Frustrations', 'Problems and Obstacles', 'Needs and Necessities', 'Fantasies and Dreams'];
    const at = H.map(h => t.indexOf(h, Math.max(0, t.indexOf('4. The customer')))), end = t.search(/\n\s*5\.\s+Doubts about/);
    const customer = [];
    H.forEach((h, k) => { if (at[k] < 0) return; const to = at.slice(k + 1).find(x => x > at[k]) ?? (end > at[k] ? end : t.length); bullets(t.slice(at[k] + h.length, to)).forEach(x => customer.push({ kind: ['Fear', 'Pain point', 'Problem', 'Need', 'Hope'][k], text: x })); });
    const doubts = pairs(between(t, /\n\s*5\.\s+Doubts about/, /\n\s*6\.\s+Tritorc/), 'Doubt:', 'How content should answer:').map(([q, a]) => ({ q, how: a }));
    const hurdles = pairs(between(t, /\n\s*6\.\s+Tritorc.s hurdles/, /\n\s*7\.\s+Where Tritorc/), 'Hurdle:', 'How to work around it:').map(([h, f]) => ({ h, fix: f }));
    const angles = bullets(between(t, /\n\s*8\.\s+Content angles/, /\n\s*9\.\s+Words/));
    const vocab = clean(between(t, /\n\s*9\.\s+Words and phrases/, null)).replace(/Tritorc Content Library.*$/, '').split(/,\s*/).map(clean).filter(x => x && x.length < 40).slice(0, 24);
    return { id: d._id, name: nice(d.name), customer, doubts, hurdles, angles, vocab };
  }
  function parseIndustry(d) {
    const t = d.text.replace(FOOT, ''), sec = between(t, /\n\s*4\.\s+Challenges and how/, /\n\s*5\.\s+When this industry/), challenges = [];
    const idx = []; const re = /Why it happens:/g; let m; while ((m = re.exec(sec))) idx.push(m.index);
    const startOf = p => { const pre = sec.slice(0, p).trimEnd(), nl = pre.lastIndexOf('\n'); return nl + 1; };
    idx.forEach((p, k) => { const ts = startOf(p), title = sec.slice(ts, p).trim(), end = idx[k + 1] != null ? startOf(idx[k + 1]) : sec.length, mm = sec.slice(p, end).match(/Why it happens:\s*([\s\S]*?)\s*Method:\s*([\s\S]*)/); if (mm) challenges.push({ title: clean(title), why: clean(mm[1]), method: clean(mm[2]) }); });
    const questions = pairs(between(t, /\n\s*9\.\s+Questions buyers ask/, /\n\s*10\.\s+Content angles/), 'Q:', 'A:').map(([q, a]) => ({ q, a }));
    const angles = bullets(between(t, /\n\s*10\.\s+Content angles/, /\n\s*11\.\s+Industry vocabulary/));
    return { id: d._id, name: nice(d.name).replace(/ and /g, ' and '), challenges, questions, angles };
  }

  /* ---------- knowledge, rebuilt only when the library changes ---------- */
  let K = null;
  const isCraft = d => d.folder === 'Application guides' && !d.note;
  const isOurs = d => d.folder !== 'Competitors' && d.folder !== '3D and tools' && !isCraft(d);
  async function knowledge() {
    const docs = await LIB.corpus(), sig = docs.length + ':' + docs.reduce((a, d) => a + (d.text || '').length, 0);
    FILE_OK = new Set(docs.filter(d => LIB.fileExists(d)).map(d => d._id));
    if (K && K.sig === sig) return K;
    const segDocs = docs.filter(d => d.folder === 'Buyer personas and pain points' && /^0[1-7]_/.test(d.name)), indDocs = docs.filter(d => d.folder === 'Industry playbooks' && /^(0[1-9]|1\d)_/.test(d.name)), appDocs = docs.filter(d => /Applications\.zip/.test(d.note) && /^0[1-5]_/.test(d.name));
    const segments = segDocs.map(parseSegment), industries = indDocs.map(parseIndustry);
    const ours = buildIndex(docs.filter(isOurs).map(d => ({ doc: d, text: maskAngles(d.text.replace(FOOT, '')) })));
    const craft = buildIndex(docs.filter(isCraft).map(d => ({ doc: d, text: d.text })));
    /* content angles, merged when two documents say nearly the same thing */
    const angles = []; const add = (text, src) => { text = clean(text); if (text.length < 15) return; const ts = new Set(toks(text)); let a = angles.find(x => jac(ts, x.tset) >= .6); if (!a) { a = { id: 'a' + angles.length, text, tset: ts, from: [] }; angles.push(a); } a.from.push(src); };
    segments.forEach(s => s.angles.forEach(x => add(x, { type: 'segment', name: s.name, id: s.id }))); industries.forEach(s => s.angles.forEach(x => add(x, { type: 'industry', name: s.name, id: s.id })));
    angles.forEach(a => { const t = tksOf(a.text); a.tks = t; a.tk = t[0] || ''; });
    /* hook patterns from the LinkedIn hooks collection */
    const hd = docs.find(d => /LinkedIn Hooks/i.test(d.name)); let hooks = [];
    if (hd) { const body = hd.text.slice(Math.max(0, hd.text.search(/Amazing LinkedIn Hooks/i))); hooks = body.split('\n').map(clean).filter(l => l.length > 14 && l.length < 110 && /_{2,}|\.\.\.|…|\?$/.test(l) && !/\b(I|my|I’m|I'm|I’ve|me)\b|twitter|\bson\b|grand|mother|father|tomato|supplement|early ris|blogger|awesome|favou?rite|lessons|never|controversial|lose some|uncomfortable|fan of|wisdom/i.test(l) && !/^\(/.test(l) && (l.match(/_{2,}/g) || []).length === 1 && /\b(about|for|of|your|the)\s+_{2,}/i.test(l)); hooks = [...new Set(hooks)]; }
    const apps = appDocs.map(d => { const t = d.text.replace(FOOT, ''), cnt = {}; Object.entries(TKX).forEach(([k, re]) => { cnt[k] = (t.toLowerCase().match(re) || []).length; }); const mx = Math.max(...Object.values(cnt)); return { id: d._id, name: nice(d.name), tks: Object.entries(cnt).filter(([, n]) => n >= Math.max(6, mx * .3)).sort((a, b) => b[1] - a[1]).map(x => x[0]), glance: cut(clean(between(t, /\n\s*1\.\s+The application at a glance[^\n]*\n/, NEXT)), 520), angle: cut(clean(between(t, /\n\s*\d{1,2}\.\s+Tritorc.s angle[^\n]*\n/, NEXT)), 720), guard: cut(clean(between(t, /\n\s*\d{1,2}\.\s+Proof points[^\n]*\n/, NEXT)), 720) }; });
    /* clean, quotable facts: an industry challenge with its method, a buyer question with its answer, a buyer doubt with how to answer it */
    const facts = []; const addF = (src, text, id) => { const ts = new Set(toks(text)); facts.push({ src, id, text: clean(text), ts, tk: tksOf(text)[0] || '' }); };
    industries.forEach(i => { i.challenges.forEach(c => addF(i.name + ' industry playbook', `${c.title}. Why it happens: ${c.why} Method: ${c.method}`, i.id)); i.questions.forEach(q => addF(i.name + ' industry playbook', `Buyers ask: ${q.q} Answer: ${q.a}`, i.id)); });
    segments.forEach(s => s.doubts.forEach(d => addF(s.name + ' customer segment', `Buyers doubt: ${d.q} How to answer: ${d.how}`, s.id)));
    K = { sig, segments, industries, angles, hooks, apps, ours, craft, facts, kw: Object.fromEntries(docs.map(d => [d._id, { linkedin: (d.text.match(/linkedin/gi) || []).length, instagram: (d.text.match(/instagram|\breels?\b/gi) || []).length, blog: (d.text.match(/\bblog|\bseo\b/gi) || []).length, video: (d.text.match(/youtube|\bvideos?\b/gi) || []).length }])), nOurs: docs.filter(isOurs).length, nCraft: docs.filter(isCraft).length, builtAt: Date.now() };
    return K;
  }

  /* ---------- evidence from connected sources ---------- */
  const ago = d => Math.round((Date.now() - new Date(d)) / 864e5);
  function evidence(DB) {
    const qs = (DB.queries || []).filter(q => !/tritorc/i.test(q.q)).map(q => ({ q: q.q, impr: q.impr || 0, clicks: q.clicks || 0, pos: q.pos || 0, ts: new Set(toks(q.q)), tk: q.tk || (tksOf(q.q)[0] || '') }));
    const voc = {}, comp = {}, pub = {};
    (DB.voc || []).filter(v => v.tk && ['question', 'objection', 'rfq'].includes(v.type)).forEach(v => { voc[v.tk] = (voc[v.tk] || 0) + (v.count || 0); });
    (DB.compAds || []).forEach(a => { if (a.tk) comp[a.tk] = (comp[a.tk] || 0) + (a.live === 'yes' ? 2 : 1); });
    (DB.compPosts || []).forEach(p => { if (p.tk) comp[p.tk] = (comp[p.tk] || 0) + 1; });
    const pubs = (DB.library || []).map(l => ({ title: l.title, date: l.published, tk: l.tk, url: l.url, ts: new Set(toks(l.title)) }));
    pubs.forEach(p => { if (p.tk && ago(p.date) <= 365) pub[p.tk] = (pub[p.tk] || 0) + 1; });
    return { qs, voc, comp, pubs, pub };
  }
  const relevantQueries = (E, ts, tk) => E.qs.filter(q => { const o = overlap(q.ts, ts); return q.ts.size && (o >= 2 || (o >= 1 && tk && q.tk === tk)); }).sort((a, b) => b.impr - a.impr);
  const covered = (E, ts) => { let best = null, bj = 0; for (const p of E.pubs) { const j = jac(ts, p.ts); if (j > bj) { bj = j; best = p; } } return bj >= .4 ? { title: best.title, date: best.date, url: best.url } : null; };

  /* ---------- scoring of content angles ---------- */
  const CUE = {
    list: /checklist|\b\d+\b|steps?\b|checks?\b|mistakes?|causes?|questions|ways|signs/i, process: /how to|how it|method|install|remov|retub|machin|cutting|hot tap|tighten|seiz|procedure|safe|on[- ]site|walk|demonstrat|vs\b|torque or/i,
    long: /guide|explain|what is|what to|why|how|decision|choos|vs\b|checklist|record|specification|plan|calibrat|standard|asme|rent|buy|cost|compar|case/i, pro: /decision|turnaround|shutdown|audit|procure|specification|plan|rent|buy|case|checklist|why|leak|record|certificate|vendor|tender|calibrat/i,
    heavy: /procure|tender|vendor|specification|audit|record|commercial|rate contract|whitepaper|template|registration|capex|in-house|certificate|rent|buy|quote|cost|price|budget|insurance|compar|contractor|decision/i, visual: /checklist|mistake|myth|\b\d+\b|steps?|seiz|corrod|fail|safe|before|after|signs/i
  };
  const fit = (ch, a, nq) => {
    const T = a.text, m = k => CUE[k].test(T) ? 1 : 0, phys = METHOD_TK.has(a.tk) ? 1 : 0;
    if (ch === 'linkedin') return Math.min(1, .72 + .28 * m('pro'));
    if (ch === 'blog') return Math.min(1, .45 + .25 * m('long') + (nq ? .3 : 0));
    if (ch === 'video') return Math.min(1, .35 + .35 * m('process') + .25 * phys);
    return Math.max(.1, Math.min(1, .3 + .35 * m('visual') + .15 * phys * m('process') - .3 * m('heavy')));
  };
  const rank = (arr, f) => { const v = arr.map(f), s = [...v].sort((x, y) => x - y); return v.map(x => (x <= 0 ? 0 : (s.filter(y => y < x).length + .5) / s.length)); };
  const HOOKCAT = { myth: /myth|nobody|holding you back|truth|worst|never|mistake|why/i, list: /\d+ (ways|reasons|things)|things to do/i, versus: /\bvs\.?\b/i, question: /\?|^are you|^do |^what|^how to|^the best way/i };
  const angleCat = t => (/\bvs\b|\bor\b.*\?|torque or|rent, buy/i.test(t) ? 'versus' : CUE.list.test(t) ? 'list' : /why|leak|fail|mistake|myth|wrong/i.test(t) ? 'myth' : 'question');
  function hooksFor(K, a) {
    const cat = angleCat(a.text); let pool = K.hooks.filter(h => HOOKCAT[cat].test(h)); if (pool.length < 3) pool = pool.concat(K.hooks.filter(h => HOOKCAT.question.test(h) || HOOKCAT.myth.test(h)));
    const label = (LABEL[a.tk] || 'this problem').toLowerCase(), seed = +a.id.slice(1) || 0, out = [];
    for (let i = 0; i < pool.length && out.length < 2; i++) { const h = pool[(seed + i * 3) % pool.length]; if (!out.includes(h)) out.push(h); }
    return out.map(h => ({ pattern: h, filled: h.replace(/_{2,}/g, label) }));
  }
  const FORMATS = {
    linkedin: a => CUE.list.test(a.text) ? 'Carousel, 6 to 8 slides: hook, why it happens, how it is managed, what to check, one question for the reader' : CUE.process.test(a.text) ? 'Short clip, 30 to 60 seconds, with a technical hook and the method in the caption' : 'Text post, 120 to 180 words: technical hook, the problem, one library fact, a question for the reader',
    instagram: a => CUE.list.test(a.text) ? 'Carousel, 5 to 7 slides, one point per slide, plain words' : CUE.process.test(a.text) ? 'Reel, 20 to 40 seconds, shows the job, text on screen' : 'Single graphic: one fact, one number, the Tritorc mark',
    blog: () => 'Article, 900 to 1,500 words: problem, cause, method, checklist, short FAQ, link to the product page',
    video: a => CUE.process.test(a.text) || METHOD_TK.has(a.tk) ? '2 to 4 minute demonstration: the problem on site, the method step by step, the result' : '60 to 90 second explainer with diagrams'
  };

  /* best two facts for an angle: structured ones first, a library passage only when nothing structured fits */
  function factsFor(k, a, N) {
    N = N || 2;
    const sc = k.facts.map(f => ({ f, s: overlap(a.tset, f.ts) + (f.tk && f.tk === a.tk ? 1 : 0) })).filter(x => x.s >= 3 || (x.s >= 2 && x.f.tk === a.tk)).sort((x, y) => y.s - x.s), out = [], seen = new Set();
    for (const x of sc) { if (seen.has(x.f.src)) continue; seen.add(x.f.src); out.push({ docId: ok(x.f.id), doc: x.f.src, folder: '', snippet: x.f.text.length > 360 ? x.f.text.slice(0, 357).replace(/\s+\S*$/, '') + ' …' : x.f.text, score: x.s }); if (out.length >= N) return out; }
    const qt = [...a.tset].concat(toks(LABEL[a.tk] || ''));
    for (const r of search(k.ours, qt, { n: N + 2, filter: d => !/\.xlsx$/i.test(d.name) })) { if (out.length >= N) break; out.push(hit(r)); }
    return out;
  }
  async function plan() {
    const DB = getDB(), k = await knowledge(), E = evidence(DB), all = k.angles;
    const raw = all.map(a => {
      const rq = relevantQueries(E, a.tset, a.tk), search = rq.reduce((s, q) => s + q.impr, 0), voc = E.voc[a.tk] || 0, comp = E.comp[a.tk] || 0, cons = new Set(a.from.map(f => f.name)).size;
      return { a, rq, search, voc, comp, cons };
    });
    const rs = rank(raw, r => r.search), rv = rank(raw, r => r.voc), rc = rank(raw, r => r.comp);
    const rows = raw.map((r, i) => {
      const a = r.a, qt = [...a.tset], f = factsFor(k, a), sup = Math.min(1, f.length / 2), cons = Math.min(1, (r.cons - 1) / 3), cov = covered(E, a.tset);
      const recentTk = E.pub[a.tk] || 0, pen = cov ? .45 : Math.min(.3, recentTk * .03);
      const base = 100 * (.3 * rs[i] + .2 * rv[i] + .12 * rc[i] + .2 * cons + .18 * sup) * (1 - pen);
      return { a, r, f, cov, base, sup, cons: r.cons };
    });
    const card = (ch, x) => {
      const a = x.a, nq = x.r.rq.length, why = [];
      if (x.r.search) why.push(`${x.r.search} search impressions in 28 days on matching queries`); if (x.r.voc) why.push(`${x.r.voc} customer mentions on ${LABEL[a.tk] || a.tk}`); if (x.r.comp) why.push(`${x.r.comp} competitor items on ${LABEL[a.tk] || a.tk}`);
      why.push(`Raised in ${x.cons} library document${x.cons === 1 ? '' : 's'}`);
      const seenS = new Set(), sources = []; a.from.forEach(f => { if (seenS.has(f.id)) return; seenS.add(f.id); sources.push({ name: f.name + (f.type === 'segment' ? ' customer segment' : ' industry playbook'), docId: ok(f.id) }); });
      why.push(x.cov ? `Similar piece already published: "${x.cov.title}"` : 'No similar piece published yet');
      return { id: a.id, angle: a.text, channel: ch, score: Math.round(x.base * fit(ch, a, nq)), tk: a.tk, tkLabel: LABEL[a.tk] || '', format: FORMATS[ch](a), why, audience: a.from.filter(f => f.type === 'segment').map(f => f.name), industries: a.from.filter(f => f.type === 'industry').map(f => f.name), covered: x.cov, sources, facts: x.f, queries: ch === 'blog' ? x.r.rq.slice(0, 4).map(q => ({ q: q.q, impr: q.impr, pos: q.pos })) : [], hooks: ch === 'linkedin' ? hooksFor(k, a) : [] };
    };
    /* top ten per channel, without near-identical topics and at most three on one product */
    const pick = list => { const out = [], per = {}; for (const c of list) { const ts = new Set(toks(c.angle)); if (out.some(o => jac(ts, new Set(toks(o.angle))) >= .35) || (per[c.tk] || 0) >= 3) continue; out.push(c); per[c.tk] = (per[c.tk] || 0) + 1; if (out.length >= 10) break; } return out; };
    const channels = {}; for (const ch of ['linkedin', 'instagram', 'blog', 'video']) channels[ch] = pick(rows.map(x => card(ch, x)).sort((a, b) => b.score - a.score));
    const PQ = { linkedin: 'linkedin post hook profile social selling engagement', instagram: 'instagram reel carousel visual social media', blog: 'blog article seo keyword headline content marketing', video: 'youtube video script thumbnail watch time' };
    /* reading material for a channel: only documents that actually talk about it (the channel word appears at least five times) */
    const playbooks = {}; for (const [ch, q] of Object.entries(PQ)) playbooks[ch] = search(k.craft, q, { n: 3, filter: d => (k.kw[d._id] || {})[ch] >= 5 }).filter(r => r.hit >= 2).map(r => ({ ...hit(r), mentions: k.kw[r.c.doc._id][ch] }));
    /* problems: customer side and Tritorc side, each with the angles that answer them */
    const answer = (text, n = 2) => { const ts = new Set(toks(text)); return all.map(a => ({ a, o: overlap(ts, a.tset) })).filter(x => x.o >= 2).sort((x, y) => y.o - x.o).slice(0, n).map(x => ({ id: x.a.id, angle: x.a.text, score: Math.round((rows.find(r => r.a === x.a) || {}).base || 0) })); };
    const problems = { segments: k.segments.map(s => ({ id: s.id, docId: ok(s.id), name: s.name, vocab: s.vocab, customer: s.customer.map(c => ({ ...c, tk: (tksOf(c.text)[0] || ''), answers: answer(c.text) })), doubts: s.doubts.map(d => ({ ...d, answers: answer(d.q) })), hurdles: s.hurdles, angles: s.angles })), industries: k.industries.map(i => ({ id: i.id, docId: ok(i.id), name: i.name, challenges: i.challenges, questions: i.questions })) };
    /* applications */
    const applications = k.apps.map(ap => {
      const tkSet = new Set(ap.tks), mine = rows.filter(x => x.a.tks.some(t => tkSet.has(t))).sort((a, b) => b.base - a.base).slice(0, 5);
      const probs = []; k.segments.forEach(s => s.customer.forEach(c => { if (c.kind !== 'Hope' && c.kind !== 'Need' && tksOf(c.text).some(t => tkSet.has(t))) probs.push({ segment: s.name, kind: c.kind, text: c.text }); })); k.industries.forEach(i => i.challenges.forEach(c => { if (tksOf(c.title + ' ' + c.method).some(t => tkSet.has(t))) probs.push({ segment: i.name, kind: 'Industry challenge', text: c.title + ': ' + c.method }); }));
      const impr = E.qs.filter(q => tkSet.has(q.tk)).reduce((s, q) => s + q.impr, 0);
      return { ...ap, docId: ok(ap.id), labels: ap.tks.map(t => LABEL[t]), demand: { impressions: impr, customers: ap.tks.reduce((s, t) => s + (E.voc[t] || 0), 0), competitors: ap.tks.reduce((s, t) => s + (E.comp[t] || 0), 0), published: ap.tks.reduce((s, t) => s + (E.pub[t] || 0), 0) }, angles: mine.map(x => ({ id: x.a.id, angle: x.a.text, score: Math.round(x.base) })), problems: probs.slice(0, 8), problemCount: probs.length };
    });
    /* trend charts: current snapshot, with the previous period wherever the source gives one */
    const tkRows = Object.keys(LABEL).map(t => { const qq = E.qs.filter(q => q.tk === t), vv = (DB.voc || []).filter(v => v.tk === t); return { tk: t, label: LABEL[t], impressions: qq.reduce((s, q) => s + q.impr, 0), clicks: qq.reduce((s, q) => s + q.clicks, 0), queries: qq.length, customers: E.voc[t] || 0, vocChange: vv.length ? Math.round(vv.reduce((s, v) => s + (v.chg || 0), 0) / vv.length) : 0, competitors: E.comp[t] || 0, published: E.pub[t] || 0, angles: all.filter(a => a.tk === t).length }; });
    const pages = (DB.pages || []).filter(p => p.prev).map(p => ({ url: p.url, clicks: p.clicks, prev: p.prev, change: Math.round((p.clicks - p.prev) / p.prev * 100) })).sort((a, b) => Math.abs(b.change) * Math.log(1 + b.prev) - Math.abs(a.change) * Math.log(1 + a.prev)).slice(0, 10);
    const rising = [...E.qs].filter(q => q.impr >= 20).sort((a, b) => b.impr - a.impr).slice(0, 10).map(q => ({ q: q.q, impr: q.impr, clicks: q.clicks, pos: q.pos }));
    /* check every suggested idea against the library */
    const ideas = {}; (DB.ideas || []).filter(i => i.status === 'suggested').forEach(i => {
      const topic = String(i.topic || '').replace(/^Content for "|"$/g, ''), brand = /tritorc/i.test(topic), qt = toks(topic).concat(toks(i.product || ''));
      const f = brand ? [] : search(k.ours, qt, { n: 3 }); const best = f[0];
      const isTopic = /^Content for\b/i.test(i.topic) || ['voc', 'library', 'catalog'].includes(i.source) && !/^(Win-back|Follow-up email|Add a clear|Rework the)/i.test(i.topic);
      ideas[i.id] = { level: !isTopic ? 'na' : brand ? 'brand' : !f.length ? 'none' : (f.length >= 2 && best.hit >= Math.min(2, [...new Set(qt)].length)) ? 'strong' : 'some', docs: isTopic ? f.map(hit) : [] };
    });
    return { builtAt: k.builtAt, corpus: { ours: k.nOurs, reading: k.nCraft, angles: all.length, segments: k.segments.length, industries: k.industries.length, applications: k.apps.length, hooks: k.hooks.length }, channels, playbooks, problems, applications, trends: { topics: tkRows, pages, queries: rising }, ideas };
  }
  /* ---------- drafting: Groq when it works, a local template when it does not ---------- */
  const MEDIA = require('./media.js')({ LIB });
  const GROQ = 'https://api.groq.com/openai/v1', hideKey = s => String(s || '').replace(/gsk_[A-Za-z0-9]+/g, '***');
  let MODEL = '', modelAt = 0, PC = null, PCAt = 0, stamps = [];
  async function planCached() { if (PC && Date.now() - PCAt < 120000) return PC; PC = await plan(); PCAt = Date.now(); return PC; }
  async function groqModel(key) {
    if (process.env.GROQ_MODEL) return process.env.GROQ_MODEL;
    if (MODEL && Date.now() - modelAt < 6 * 3600e3) return MODEL;
    const r = await fetch(GROQ + '/models', { headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error('Groq answered ' + r.status + ' when listing models');
    const ids = ((await r.json()).data || []).map(m => m.id), pref = ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.1-8b-instant'];
    MODEL = pref.find(x => ids.includes(x)) || ids.find(i => /llama|gpt-oss|qwen|kimi/i.test(i) && !/whisper|guard|tts|vision|orpheus|safeguard/i.test(i)) || '';
    if (!MODEL) throw new Error('No chat model is available on this Groq key'); modelAt = Date.now(); return MODEL;
  }
  /* what each channel's draft is made of: the model fills these keys, the server turns them into labelled parts */
  const SHAPE = {
    linkedin: { say: 'a LinkedIn post', keys: '"hook": one plain line, at most 18 words, that names the problem; "problem": 1 or 2 sentences; "cause": 1 or 2 sentences on why it happens; "steps": a list of 3 or 4 short action items (each under 18 words) on what works; "takeaway": one sentence; "question": one question for the reader; "slides": 6 objects {"title": at most 8 words, "body": at most 30 words}' },
    instagram: { say: 'an Instagram post', keys: '"hook": one punchy line of at most 12 words; "points": a list of exactly 3 short lines (each under 16 words); "cta": one short line; "slides": 6 objects {"title": at most 8 words, "body": at most 30 words}' },
    blog: { say: 'a long-form blog article of about 1,100 to 1,400 words', keys: '"title": at most 12 words; "meta": a search description of at most 150 characters; "intro": 100 to 140 words in two short paragraphs separated by a blank line; "sections": 6 objects {"heading": at most 8 words, "body": 140 to 190 words in 2 or 3 paragraphs separated by a blank line}; "checklist": 5 to 7 items a reader can use on site (each under 20 words); "faq": 4 objects {"q": a question, "a": an answer of 2 or 3 sentences}; "conclusion": 50 to 80 words that ends by inviting the reader to talk to the Tritorc team; "slides": []' },
    video: { say: 'a video script of 60 to 120 seconds', keys: '"title": at most 10 words; "scenes": 5 to 7 objects {"time": like "0-5 s", "spoken": the voice-over line, "onscreen": at most 8 words of on-screen text, "show": what the camera shows}; "slides": []' }
  };
  function promptFor(card, k, ch) {
    const app = k.apps.find(a => a.tks.includes(card.tk)), segs = k.segments.filter(s => card.audience.includes(s.name)), vocab = [...new Set(segs.flatMap(s => s.vocab))].slice(0, 14);
    const sys = 'You write content for Tritorc, an industrial company in controlled bolting, on-site machining, tube tools and hot tapping. Write plain, precise English for maintenance, reliability, turnaround and procurement people. Use ONLY the facts supplied. Do not invent numbers, customers, certifications, standards, results or guarantees. Do not mention competitors. No emojis, no exclamation marks, no words like best or leading. Never say that a permit, isolation, test or check is unnecessary, and never say a method is safe, risk-free or removes a hazard, unless a fact says exactly that; keep every caveat the facts contain. Every sentence must be supported by a supplied fact: do not add consequences, causes, benefits or industries that are not in the facts. Keep each field short and separate, never merge fields into one paragraph. Answer with one JSON object and nothing else.';
    const sysBlog = 'You write long-form articles for Tritorc, an industrial company in controlled bolting, on-site machining, tube tools and hot tapping. Write plain, precise English for maintenance, reliability, turnaround and procurement people, the way an experienced field engineer would explain it to a colleague. An article is meant to be long and useful: build depth by explaining the supplied facts in full. Define each term the first time it appears, walk through the reasoning and the method step by step in the order the work is done, say what to check and why it matters, and connect one section to the next. You may explain in general terms why something matters and define the words a reader may not know, but you must not add any number, standard, customer, certification, result, benefit, guarantee or industry that is not in the facts, and you must not state any specific procedure, tool, instrument, cutter, setting, tolerance, measurement, pass count, test, acceptance limit or sequence unless a fact states it. Never say that something is required, must be done, is always done or is sufficient unless a fact says so; use words like often, can, may and depends on. When the facts are thin, write a shorter article instead of adding detail: depth must come from explaining the supplied facts and from what the reader should confirm with the Tritorc team, never from new instructions. Do not mention competitors. No emojis, no exclamation marks, no words like best or leading. Never say that a permit, isolation, test or check is unnecessary, and never say a method is safe, risk-free or removes a hazard, unless a fact says exactly that; keep every caveat the facts contain. Some of the facts may be only loosely related to the topic: leave out any fact that does not belong in an article on exactly this topic. Do not give examples of equipment, components, plants, industries, qualifications, certificates or situations unless a fact names them. Do not describe how a hazard is controlled or how safe a job is. Do not pad or repeat yourself: every paragraph must add something new. Separate paragraphs inside a field with a blank line. Answer with one JSON object and nothing else.';
    const user = [`Write ${SHAPE[ch].say} as a JSON object with these keys: ${SHAPE[ch].keys}; plus "image_prompt": one sentence describing a realistic photo for this topic, with no text in the image; "hashtags": up to 5 hashtags.`,
      `Topic: ${card.angle}`, `Product area: ${card.tkLabel || 'general'}`, `Audience: ${card.audience.concat(card.industries).join(', ') || 'maintenance and reliability teams'}`,
      'Facts you may use (from Tritorc documents):', ...card.facts.map((f, i) => `${i + 1}. ${f.snippet}`),
      card.hooks.length && (ch === 'linkedin' || ch === 'instagram') ? 'Opening patterns (use one only if it reads naturally, otherwise write your own opener): ' + card.hooks.map(h => h.filled).join(' | ') : '', vocab.length ? 'Words this audience uses: ' + vocab.join(', ') : '',
      app && app.guard ? 'Do not claim or imply (from the Tritorc application document): ' + app.guard : '', card.queries.length ? 'Searches people make: ' + card.queries.map(q => q.q).join(', ') : ''].filter(Boolean).join('\n');
    return [{ role: 'system', content: ch === 'blog' ? sysBlog : sys }, { role: 'user', content: user }];
  }
  const parseJson = t => { try { return JSON.parse(t); } catch { } const m = String(t).match(/\{[\s\S]*\}/); if (m) try { return JSON.parse(m[0]); } catch { } return null; };
  const TX = (v, n) => String(v == null ? '' : v).replace(/[‐-―]/g, '-').replace(/[ \t]+\n/g, '\n').trim().slice(0, n);
  const LST = (v, n, m) => (Array.isArray(v) ? v : []).map(x => TX(typeof x === 'string' ? x : x && (x.text || x.step || x.point), m)).filter(Boolean).slice(0, n);
  const BUL = a => a.map(x => '• ' + x.replace(/^[•\-\*]\s*/, '')).join('\n');
  /* one place that knows how each channel's parts are laid out, used for both Groq and local drafts */
  function assemble(d, ch, card) {
    const P = [], add = (label, text) => { text = String(text || '').trim(); if (text) P.push({ label, text }); };
    if (ch === 'linkedin') { add('Hook', TX(d.hook, 200)); add('The problem', TX(d.problem, 500)); add('Why it happens', TX(d.cause, 500)); add('What works', BUL(LST(d.steps, 5, 220))); add('Takeaway', TX(d.takeaway, 300)); add('Question for readers', TX(d.question, 250)); }
    else if (ch === 'instagram') { add('Hook', TX(d.hook, 150)); add('Key points', BUL(LST(d.points, 4, 200))); add('Call to action', TX(d.cta, 200)); }
    else if (ch === 'blog') { add('Title', '# ' + TX(d.title, 120).replace(/^#+\s*/, '')); add('Search description', TX(d.meta, 170)); add('Introduction', TX(d.intro, 1500)); (Array.isArray(d.sections) ? d.sections : []).slice(0, 8).forEach((x, i) => x && add('Section ' + (i + 1), '## ' + TX(x.heading, 100) + '\n' + TX(x.body, 2000))); add('Checklist', '## Checklist\n' + BUL(LST(d.checklist, 8, 220))); (Array.isArray(d.faq) ? d.faq : []).slice(0, 5).forEach((x, i) => x && add('FAQ ' + (i + 1), 'Q: ' + TX(x.q, 200) + '\nA: ' + TX(x.a, 800))); add('Conclusion', TX(d.conclusion, 900)); }
    else { add('Title', TX(d.title, 120)); (Array.isArray(d.scenes) ? d.scenes : []).slice(0, 8).forEach((x, i) => x && add('Scene ' + (i + 1) + (x.time ? ' · ' + TX(x.time, 20) : ''), 'Spoken: ' + TX(x.spoken, 400) + (x.onscreen ? '\nOn screen: ' + TX(x.onscreen, 120) : '') + (x.show ? '\nShow: ' + TX(x.show, 220) : ''))); }
    const slides = ch === 'linkedin' || ch === 'instagram' ? (Array.isArray(d.slides) ? d.slides : []).slice(0, 8).map(x => ({ title: TX(x && x.title, 90), body: TX(x && x.body, 260) })).filter(x => x.title || x.body) : [];
    const tags = (Array.isArray(d.hashtags) ? d.hashtags : []).map(h => TX(h, 40)).filter(Boolean).slice(0, 6);
    return { headline: TX(d.headline || d.title || d.hook, 90) || card.angle, parts: P, words: P.map(p => p.text).join(' ').split(/\s+/).filter(Boolean).length, post: P.map(p => p.text).join('\n\n'), slides, imagePrompt: TX(d.image_prompt || d.imagePrompt, 400), hashtags: tags };
  }
  async function groqDraft(card, k, ch) {
    const key = process.env.GROQ_API_KEY; if (!key) throw new Error('No Groq key is set on the server');
    const model = await groqModel(key); let body = { model, messages: promptFor(card, k, ch), temperature: .3, max_tokens: ch === 'blog' ? 6000 : 3500, response_format: { type: 'json_object' } };
    if (/gpt-oss/i.test(model)) body.reasoning_effort = 'low';
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(GROQ + '/chat/completions', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(ch === 'blog' ? 80000 : 40000) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { if (r.status === 400 && (body.response_format || body.reasoning_effort)) { delete body.response_format; delete body.reasoning_effort; lastErr = 'Groq refused a request option'; continue; } throw new Error('Groq answered ' + r.status + (j.error && j.error.message ? ': ' + hideKey(j.error.message).slice(0, 140) : '')); }
      const ch0 = (j.choices && j.choices[0]) || {}, d = parseJson(ch0.message && ch0.message.content);
      if (!d) { lastErr = 'Groq returned a reply that could not be read (finish reason: ' + (ch0.finish_reason || 'unknown') + ')'; continue; }
      const out = assemble(d, ch, card); if (out.parts.length < (ch === 'instagram' ? 2 : 3)) { lastErr = 'Groq returned an incomplete draft'; continue; } return { model, draft: out };
    }
    throw new Error(lastErr || 'Groq did not return a draft');
  }
  /* local template: only rearranges the library facts, never adds claims */
  function parseFact(f) {
    const m = f.snippet.match(/^(.*?)\.\s*Why it happens:\s*(.*?)\s*Method:\s*([\s\S]*)$/); if (m) return { kind: 'ch', title: m[1], why: m[2], method: m[3].replace(/ …$/, '') };
    const q = f.snippet.match(/^Buyers ask:\s*(.*?\?)\s*Answer:\s*([\s\S]*)$/); if (q) return { kind: 'qa', q: q[1], a: q[2].replace(/ …$/, '') };
    return { kind: 'raw', text: f.snippet };
  }
  function localDraft(card, ch) {
    const fs = card.facts.map(parseFact), c1 = fs.find(f => f.kind === 'ch') || fs[0], c2 = fs.filter(f => f !== c1).find(f => f.kind === 'ch'), qa = fs.find(f => f.kind === 'qa');
    const label = card.tkLabel || 'bolting and machining', tag = '#' + label.replace(/[^A-Za-z0-9]+/g, ''), ind = card.industries[0] || 'plant';
    const prob = c1 ? (c1.kind === 'ch' ? c1.title + '.' : c1.kind === 'qa' ? c1.q : c1.text) : card.angle, why = c1 && c1.kind === 'ch' ? c1.why : '', fix = c1 && c1.kind === 'ch' ? c1.method : c1 && c1.kind === 'qa' ? c1.a : '';
    const steps = [fix, c2 && `${c2.title}: ${c2.method}`].filter(Boolean).flatMap(t => t.split(/;\s+/)).map(t => t.replace(/\.$/, '')).filter(Boolean).slice(0, 4);
    const cta = 'Share the joint or tube details and your outage dates with the Tritorc team and we will help you plan the job.';
    const slides = [{ title: card.angle, body: label }, { title: 'The problem', body: prob }, why && { title: 'Why it happens', body: why }, fix && { title: 'What works', body: fix }, c2 && { title: c2.title, body: c2.method }, { title: 'Plan it early', body: cta }].filter(Boolean).slice(0, 6);
    const d = { headline: card.angle, image_prompt: `Realistic industrial photo of ${label.toLowerCase()} work in progress at a ${ind.toLowerCase()} site, technicians in safety gear, natural light, no text, no logos`, slides };
    if (ch === 'linkedin') Object.assign(d, { hook: card.angle, problem: prob, cause: why, steps, takeaway: cta, question: 'Which of these do you check first on your next outage?' });
    else if (ch === 'instagram') Object.assign(d, { hook: card.angle, points: steps.slice(0, 3).length ? steps.slice(0, 3) : [prob], cta: 'Send us the job details and we will help you plan it.', hashtags: [tag, '#maintenance', '#reliability'] });
    else if (ch === 'blog') {
      const chs = fs.filter(f => f.kind === 'ch'), qas = fs.filter(f => f.kind === 'qa'), raws = fs.filter(f => f.kind === 'raw'), sec = [{ heading: 'The problem', body: prob }];
      chs.forEach((f, i) => { if (i === 0) { if (f.why) sec.push({ heading: 'Why it happens', body: f.why }); if (f.method) sec.push({ heading: 'How it is managed', body: f.method.split(/;\s+/).join('. ').replace(/\.\s*\./g, '.') }); } else sec.push({ heading: f.title.replace(/\.$/, ''), body: [f.why, f.method].filter(Boolean).join(' ') }); });
      raws.slice(0, 2).forEach(f => sec.push({ heading: 'Good to know', body: f.text.replace(/ …$/, '') }));
      sec.push({ heading: 'Before you start', body: cta });
      const faq = qas.slice(0, 4).map(f => ({ q: f.q, a: f.a })); if (!faq.length) faq.push({ q: 'What should we check first?', a: why || prob });
      Object.assign(d, { title: card.angle, meta: TX(`${prob} ${why}`, 150), intro: `${prob} ${why}`.trim(), sections: sec.slice(0, 7), checklist: steps, faq, conclusion: cta, slides: [] });
    }
    else Object.assign(d, { title: card.angle, scenes: [{ time: '0-5 s', spoken: card.angle, onscreen: label, show: 'The job on site' }, { time: '5-25 s', spoken: prob, show: 'The problem as it looks on site' }, why && { time: '25-45 s', spoken: why }, fix && { time: '45-90 s', spoken: fix, show: 'The method, step by step' }, { time: 'Last 10 s', spoken: cta, onscreen: 'Talk to Tritorc' }].filter(Boolean), slides: [] });
    return assemble(d, ch, card);
  }
  const readJson = req => new Promise(ok => { let b = ''; req.on('data', d => { b += d; if (b.length > 20000) req.destroy(); }); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); req.on('error', () => ok({})); });
  async function draft(id, ch) {
    const P = await planCached(); let card = (P.channels[ch] || []).find(c => c.id === id); if (!card) return { error: 'That recommendation is no longer in the list. Reload the page.', code: 404 };
    const k = await knowledge(); if (ch === 'blog') { const ang = k.angles.find(x => x.id === card.id); if (ang) { const more = factsFor(k, ang, 6); if (more.length > card.facts.length) card = { ...card, facts: more }; } }
    const now = Date.now(); stamps = stamps.filter(t => now - t < 60000);
    let out, why = '';
    if (stamps.length >= 20) why = 'Too many drafts in the last minute';
    else { stamps.push(now); try { const g = await groqDraft(card, k, ch); out = { source: 'groq', model: g.model, draft: g.draft }; } catch (e) { why = hideKey(e.message || e).slice(0, 200); } }
    if (!out) out = { source: 'local', model: '', reason: why, draft: localDraft(card, ch) };
    let media = { photos: [], videos: [], logo: null, badges: [] }; try { media = await MEDIA.forCard(card, card.facts.map(f => f.snippet)); } catch (e) { media.error = String(e.message || e).slice(0, 120); }
    return { ...out, channel: ch, angle: card.angle, tkLabel: card.tkLabel, facts: card.facts, sources: card.sources, media };
  }
  const INTEL = require('./compintel.js')({ getDB: ctx.getDB, LIB, cw: ctx.cw || (() => null), tksOf, stem, LABEL });
  async function route(req, res, p, M, U) {
    if (p === '/recs/plan' && M === 'GET') { try { PC = await plan(); PCAt = Date.now(); return send(res, 200, PC), true; } catch (e) { return send(res, 500, { error: String(e.message || e).slice(0, 300) }), true; } }
    if (p === '/recs/draft' && M === 'POST') {
      const b = await readJson(req); if (!b.id || !/^(linkedin|instagram|blog|video)$/.test(b.channel)) return send(res, 400, { error: 'Missing recommendation.' }), true;
      try { const r = await draft(String(b.id), b.channel); return send(res, r.code || 200, r), true; } catch (e) { return send(res, 500, { error: hideKey(e.message || e).slice(0, 300) }), true; }
    }
    if (p === '/recs/competitors' && M === 'GET') { try { return send(res, 200, await INTEL.build()), true; } catch (e) { return send(res, 500, { error: hideKey(e.message || e).slice(0, 300) }), true; } }
    const im = p.match(/^\/recs\/img\/([a-f0-9]{6,32})\/(\d{1,4})(\/mask)?$/);
    if (im && M === 'GET') { try { await MEDIA.serve(res, send, im[1], +im[2], !!im[3]); } catch (e) { send(res, 500, { error: 'Could not read that picture.' }); } return true; }
    return false;
  }
  return { route, plan, draft, localDraft, knowledge, competitors: () => INTEL.build() };
};
