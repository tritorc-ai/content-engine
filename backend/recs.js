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

