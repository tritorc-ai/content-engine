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

