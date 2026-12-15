'use strict';
/* Competitor intelligence for the Competitor watch tab.
   Reads what the weekly e-mail collects (blogs, sitemaps, social, news, Google rank) and sets it against what Tritorc publishes
   and what the library holds, so each competitor shows: what they are doing, what is different from us, and how much we provide.
   Read only: it never starts a scan. */
module.exports = function (ctx) {
  const { getDB, LIB, cw, tksOf, stem, LABEL } = ctx;
  const DAY = 864e5, iso = t => new Date(t).toISOString().slice(0, 10), TODAY = () => iso(Date.now()), agoDate = n => iso(Date.now() - n * DAY);
  const daysSince = d => d ? Math.floor((Date.now() - Date.parse(d)) / DAY) : 9999;
  const LANGPATH = /^\/(?:[a-z]{2}|[a-z]{2}-[a-z]{2})(?:\/|$)/i;
  const OURS_DOCS = new Set(['Product catalogs', 'Datasheets and flyers', 'Industry leaflets', 'Company and capability', 'Industry playbooks']);
  const NOISE = new Set('post posts reel reels video videos view views instagram linkedin youtube shorts facebook twitter tiktok hashtag india indian private limited pvt ltd llc inc corp company official page website click link read more learn visit contact today team great new news happy years year world global best leading quality products product solutions solution services service industrial industry tools tool systems system'.split(' '));
  const MORE = new Set('every above beyond provide provides provided combines combine image images photo photos organization followers follower action series square drive anytime practical accuracy mechanic seconds minute minutes hours always never really made make makes making build built building help helps helping take takes taking need needs needed want wants find finds finding work works working works while where which would could should their there these those about after before between during through under again further other another because being doing having getting going great good better strong stronger power powered proven trusted trust ready easy fast faster speed true full higher highest lower lowest every everything everyone anyone anywhere across around along among within without watch watching view check below above next first last more most many much such only just even also still ever very over into from with that this than then them they your yours ours will shall might must like likely just here when what whose whom whether join joined joining year years month months week weeks days today tomorrow yesterday happy thank thanks welcome follow following followed reel reels short shorts story stories live learn learning discover explore enjoy experience experienced expert experts professional professionals customer customers client clients report reports close closed december january february march april june july august september october november doesn don isn aren wasn didn won couldn wouldn shouldn support details detail choose chosen demanding accurate accurately complete completely ensure ensures ensuring offer offers offering options option range ranges various variety quality available including include includes'.split(' '));
  const CH = { instagram: 'Instagram', linkedin: 'LinkedIn', youtube: 'YouTube', facebook: 'Facebook', news: 'News', website: 'Website' }, chName = c => CH[c] || (c[0].toUpperCase() + c.slice(1));
  const CAPS_SKIP = new Set('HTTP HTTPS HYDRAULIC TORQUE WRENCH WRENCHES BOLTING TOOLS TOOL INDIA GCC UAE KSA MENA ATEX ISO CE API ASME NEW POST REEL VIDEO VIDEOS TIPS TIP FREE SALE LIVE BEST WORLD GLOBAL LTD PVT LLC INC CORP USA USD PSI BAR NM LBS FT KGF HDPE TEAM TODAY WHAT WHY HOW THE AND FOR WITH FROM YOUR OUR'.split(' '));
  const modelsIn = (txt, own) => { const m = {}; String(txt || '').replace(/\b[A-Z][A-Z0-9-]{3,11}\b/g, w => { const lw = w.toLowerCase(); if (CAPS_SKIP.has(w) || own.has(lw) || /^\d+$/.test(w) || /^[A-Z]-?\d+$/.test(w)) return w; m[w] = (m[w] || 0) + 1; return w; }); return m; };
  const slugText = u => { try { return decodeURIComponent(new URL(u).pathname).replace(/\.(html?|php|aspx?)$/i, '').replace(/[-_/]+/g, ' ').trim(); } catch (e) { return ''; } };
  const pathOf = u => { try { return new URL(u).pathname; } catch (e) { return ''; } };
  const wordsIn = (t, skip) => String(t || '').toLowerCase().replace(/#/g, ' ').replace(/[^a-z\s-]/g, ' ').split(/\s+/).map(w => w.replace(/^-+|-+$/g, '')).filter(w => w.length >= 5 && w.length <= 16 && !NOISE.has(w) && !MORE.has(w) && !skip.has(w) && !skip.has(stem(w)));
  const topTk = t => (tksOf(t) || [])[0] || '';
  let VOCAB = null, vocabAt = 0;
  async function vocab(DB) {
    if (VOCAB && Date.now() - vocabAt < 30 * 60e3) return VOCAB;
    const set = new Set(); const add = t => String(t || '').toLowerCase().split(/[^a-z]+/).forEach(w => { if (w.length >= 4) { set.add(w); set.add(stem(w)); } });
    try { for (const d of await LIB.corpus()) if (!['Competitors', '3D and tools', 'Application guides'].includes(d.folder)) add(d.text); } catch (e) { }
    (DB.library || []).forEach(l => add(l.title)); VOCAB = set; vocabAt = Date.now(); return set;
  }

  async function build() {
    const DB = getDB(), C = cw(); if (!C) return { error: 'The competitor scan is not available on this server.' };
    const raw = C.raw(), today = TODAY(), W = { from: agoDate(29), to: today, pFrom: agoDate(59), pTo: agoDate(30) };
    let F = {}; try { F = await C.facts(W, true); } catch (e) { F = {}; }
    const V = await vocab(DB), lib = DB.library || [];
    /* ---- us ---- */
    const mine12 = lib.filter(l => daysSince(l.published) <= 365), mine30 = lib.filter(l => daysSince(l.published) <= 30);
    const byCh = {}; mine12.forEach(l => byCh[l.channel] = (byCh[l.channel] || 0) + 1);
    const recs = await LIB.records().catch(() => []), docsBy = {};
    recs.filter(d => OURS_DOCS.has(d.folder)).forEach(d => String(d.tks || '').split(',').map(x => x.trim()).filter(Boolean).forEach(t => docsBy[t] = (docsBy[t] || 0) + 1));
    const usTopic = {}; Object.keys(LABEL).forEach(t => usTopic[t] = { pieces: mine12.filter(l => l.tk === t).length, last30: mine30.filter(l => l.tk === t).length, docs: docsBy[t] || 0 });
    const ourCh = new Set(Object.keys(byCh).map(c => c.toLowerCase()));
    /* ---- each competitor ---- */
    const comps = [], themTopic = {}; Object.keys(LABEL).forEach(t => themTopic[t] = {});
    const skipAll = new Set(raw.competitors.flatMap(c => [c.name.toLowerCase(), ...c.name.toLowerCase().split(/\s+/)]));
    for (const c of raw.competitors) {
      const rec = raw.comps[c.id] || { posts: [], urls: {}, social: {} }, why = rec.why || '';
      const own = new Set([...skipAll, ...c.name.toLowerCase().split(/\s+/), String(c.website || '').replace(/^https?:\/\/(www\.)?/, '').split(/[./]/)[0]]);
      const urlsAll = Object.entries(rec.urls || {}), urls = urlsAll.filter(([u]) => !LANGPATH.test(pathOf(u))), posts = (rec.posts || []).filter(p => p.title);
      const topics = {}, bump = (t, k) => { if (!t) return; (topics[t] = topics[t] || { pages: 0, posts: 0, social: 0 })[k]++; };
      urls.forEach(([u]) => bump(topTk(slugText(u)), 'pages'));
      const social = {}, items = [], wordN = {}, modelN = {};
      for (const [ch, st] of Object.entries(rec.social || {})) {
        const all = Object.values(st).filter(x => x && x.text), dt = x => x.date || x.seen || '';
        const v30 = all.filter(x => daysSince(dt(x)) <= 30).length, newest = all.filter(dt).sort((a, b) => dt(b).localeCompare(dt(a)))[0];
        social[ch] = { total: all.length, v30, latest: newest ? { text: String(newest.text).slice(0, 140), date: dt(newest), url: newest.url || '' } : null };
        all.forEach(x => { if (ch !== 'news' && daysSince(dt(x)) <= 365) { bump(topTk(x.text), 'social'); wordsIn(x.text, own).forEach(w => wordN[w] = (wordN[w] || 0) + 1); const mm = modelsIn(x.text, own); Object.keys(mm).forEach(k => modelN[k] = (modelN[k] || 0) + mm[k]); } if (dt(x)) items.push({ ch, date: dt(x), text: String(x.text).slice(0, 170), url: x.url || '' }); });
      }
      posts.forEach(p => { wordsIn(p.title, own).forEach(w => wordN[w] = (wordN[w] || 0) + 1); if (daysSince(p.date) <= 365) bump(topTk(p.title), 'posts'); const mm = modelsIn(p.title, own); Object.keys(mm).forEach(k => modelN[k] = (modelN[k] || 0) + mm[k]); if (p.date) items.push({ ch: 'website', date: p.date, text: p.title, url: p.url || '' }); });
      items.sort((a, b) => b.date.localeCompare(a.date));
      const doing = items.filter(x => x.ch !== 'news').slice(0, 5), news = items.filter(x => x.ch === 'news').slice(0, 2);
      const posts30 = posts.filter(p => daysSince(p.date) <= 30).length, items7 = items.filter(x => x.ch !== 'news' && daysSince(x.date) <= 7).length, social30 = Object.entries(social).filter(([k]) => k !== 'news').reduce((s, [, v]) => s + v.v30, 0);
      const newPages = urlsAll.filter(([, u]) => u.first && daysSince(u.first) <= 30).length, updated = urlsAll.filter(([, u]) => u.lastmod && daysSince(u.lastmod) <= 30).length;
      const blocked = /block|403|denied/i.test(why), status = blocked && !urls.length ? 'blocked' : (posts30 + social30 + newPages > 0 ? 'active' : (urls.length || posts.length || Object.keys(social).length ? 'quiet' : 'nodata'));
      const topList = Object.entries(topics).map(([tk, o]) => ({ tk, label: LABEL[tk] || tk, n: o.posts + o.social, pages: o.pages, posts: o.posts, social: o.social })).sort((a, b) => b.n - a.n || b.pages - a.pages);
      topList.forEach(t => { themTopic[t.tk] = themTopic[t.tk] || {}; themTopic[t.tk][c.id] = { n: t.n, pages: t.pages }; });
      const themWords = Object.entries(wordN).sort((a, b) => b[1] - a[1]).filter(([w, n]) => n >= 2).map(([w, n]) => ({ w, n, we: V.has(w) || V.has(stem(w)) }));
      /* what is different from us, in plain sentences that can be checked */
      const diff = [];
      for (const [ch, s] of Object.entries(social)) if (ch !== 'news' && s.total >= 2 && !ourCh.has(ch)) diff.push(`Posts on ${chName(ch)} (${s.total} found${s.v30 ? ', ' + s.v30 + ' in the last 30 days' : ''}). Our content log has no ${chName(ch)} entries in the last 12 months.`);
      topList.filter(t => (t.n >= 2 || t.pages >= 8) && (usTopic[t.tk] || {}).pieces === 0).slice(0, 2).forEach(t => diff.push(`Covers ${t.label.toLowerCase()} (${t.n ? t.n + ' posts or videos' : ''}${t.n && t.pages ? ', ' : ''}${t.pages ? t.pages + ' website pages' : ''}). Our content log has nothing on it in 12 months.`));
      const only = themWords.filter(w => !w.we).slice(0, 5).map(w => w.w); if (only.length >= 2) diff.push(`Words they repeat that our library and posts do not use: ${only.join(', ')}.`);
      if (posts.length) diff.push(`Blog: ${posts30} post${posts30 === 1 ? '' : 's'} in 30 days. We logged ${mine30.filter(l => l.channel === 'Website').length} Website piece${mine30.filter(l => l.channel === 'Website').length === 1 ? '' : 's'} in the same time.`);
      const products = Object.entries(modelN).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([w, n]) => ({ w, n }));
      comps.push({
        id: c.id, name: c.name, website: c.website || '', reads: c.reads || {}, status, why, scanned: rec.scanned || '', baseline: rec.baseline || '',
        site: { pages: urls.length, pagesAll: urlsAll.length, posts: posts.length, posts30, newPages, updated, latest: posts.slice(0, 3).map(p => ({ title: p.title, date: p.date || '', url: p.url || '' })) },
        social, doing, news, items30: posts30 + social30, items7, products, topics: topList.slice(0, 6), words: themWords.slice(0, 8), diff: diff.slice(0, 4)
      });
    }
    /* ---- head to head: how much we provide against them, per product topic ---- */
    const head = Object.keys(LABEL).map(tk => {
      const per = themTopic[tk] || {}, rows = Object.entries(per).map(([id, o]) => ({ id, name: (raw.competitors.find(c => c.id === id) || {}).name || '', n: o.n, pages: o.pages })), u = usTopic[tk];
      const recent = rows.reduce((s, r) => s + r.n, 0), maxN = rows.reduce((m, r) => Math.max(m, r.n), 0), pages = rows.reduce((m, r) => Math.max(m, r.pages), 0), lead = rows.slice().sort((x, y) => y.n - x.n || y.pages - x.pages)[0];
      const covered = rows.filter(r => r.n > 0).length;
      const verdict = !recent && !pages && !u.pieces ? 'none' : (recent < 2 && pages < 8) ? (u.pieces ? 'ours' : 'none') : !u.pieces ? 'gap' : u.pieces >= maxN ? 'lead' : u.pieces >= maxN * .4 ? 'close' : 'behind';
      return { tk, label: LABEL[tk], us: u, recent, maxRecent: maxN, pages, covered, leader: lead && (lead.n || lead.pages) ? lead.name : '', rows: rows.filter(r => r.n || r.pages).sort((x, y) => y.n - x.n || y.pages - x.pages), verdict };
    }).sort((a, b) => (b.recent + b.pages / 10 + b.us.pieces) - (a.recent + a.pages / 10 + a.us.pieces));
    /* ---- words and tags across all competitors ---- */
    const all = {}; comps.forEach(c => c.words.forEach(w => { all[w.w] = (all[w.w] || { n: 0, we: w.we, by: [] }); all[w.w].n += w.n; all[w.w].by.push(c.name); }));
    const prod = []; comps.forEach(c => c.products.forEach(p => prod.push({ w: p.w, n: p.n, by: c.name })));
    const wordsAll = Object.entries(all).sort((a, b) => b[1].n - a[1].n).slice(0, 24).map(([w, o]) => ({ w, n: o.n, we: o.we, by: o.by.length }));
    const act = comps.filter(c => c.status === 'active').length;
    return {
      builtAt: new Date().toISOString(), scanAt: raw.scanAt, serpAt: raw.serpAt, errors: raw.errors, window: W,
      summary: { watched: comps.length, active: act, items30: comps.reduce((s, c) => s + c.items30, 0), items7: comps.reduce((s, c) => s + c.items7, 0), ourPieces12: mine12.length, ourPieces30: mine30.length, ourByChannel: byCh },
      serp: (F.regionSerp || []).map(r => ({ region: r.region, query: r.query, at: r.at, tritorcPos: r.tritorcPos, rivals: r.rivals, top3: r.top3 })),
      mentions: { total: (F.mentions || {}).total || 0, week: (F.mentions || {}).week || 0, items: ((F.mentions || {}).items || []).slice(0, 4), latest: (F.latestMentions || []).slice(0, 3) },
      hashtags: (F.hashtags || []).slice(0, 8), comps, head, words: wordsAll, products: prod.sort((a, b) => b.n - a.n).slice(0, 14)
    };
  }
  return { build };
};
