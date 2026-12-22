'use strict';
/* Markets tab: for one location, which customer personas matter, what to publish for them, and which website folder to publish it in.
   Nothing here is typed in by hand. Every figure comes from a connected source for the chosen period:
     GA4 (visitors, pages, language, channel and leads by country), Search Console (queries and pages by country),
     ERP Next (who bought, by country, customer group, industry and item), Runo (calls and enquiries by country),
     the live sitemap, robots.txt and pages of the website (which folders exist and what each one holds).
   Personas and angles are the text of the library documents (buyer personas and industry playbooks), ranked by how closely
   each one matches what this location actually searches, reads and buys. A source that is not connected is listed as such and adds nothing. */
module.exports = function (ctx) {
  const { send, ga4Run, gscQuery, erpGet, runoCalls, runoInteractions, knowledge, competitors, leadEvents, tkLabel } = ctx;
  const SITE = (process.env.SITE_URL || 'https://tritorc.com').replace(/\/$/, '');
  const DAY = 864e5, iso = t => new Date(t).toISOString().slice(0, 10), today = () => iso(Date.now());
  const num = (v, d) => (Number.isFinite(+v) ? +v : d || 0), r1 = n => Math.round(n * 10) / 10, r0 = Math.round;

  /* Heuristics, stated on the page too: change them here if the business reads the data differently. */
  const HEUR = {
    srcWeight: { search: .35, site: .25, buyers: .20, items: .10, crm: .10 }, // how much each kind of evidence counts in a location's profile
    minImpr: 300, minSessions: 100, minInvoices: 5, // below all three, a location is shown as "thin data"
    liftHigh: 1.25, liftLow: .8, // over / under-indexes against all markets
    langShare: .10, langMinSessions: 20, // a language is worth serving when this share of visitors use it
    ownFolderMin: .5, // below this share of visitors landing in their own folder, flag a leak
    newFolderMinSessions: 50, newFolderMinShare: .005, newFolderTopN: 3, // folderless country worth its own folder
    hubShare: .25 // a folderless country already lands mostly in one folder: use it as the hub
  };

  /* ---------- countries: ISO codes (GA4 uses 2 letters, Search Console 3 letters), names, business regions ---------- */
  const ISO_ROWS = 'AFafg5AXala6ALalb6DZdza3ASasm8ADand6AOago3AIaia7AQata8AGatg7ARarg7AMarm4AWabw7AUaus8ATaut6AZaze4BSbhs7BHbhr1BDbgd5BBbrb7BYblr6BEbel6BZblz7BJben3BMbmu7BTbtn5BObol7BQbes7BAbih6BWbwa3BVbvt7BRbra7IOiot3BNbrn8BGbgr6BFbfa3BIbdi3CVcpv3KHkhm8CMcmr3CAcan7KYcym7CFcaf3TDtcd3CLchl7CNchn8CXcxr8CCcck8COcol7KMcom3CGcog3CDcod3CKcok8CRcri7CIciv3HRhrv6CUcub7CWcuw7CYcyp4CZcze6DKdnk6DJdji3DMdma7DOdom7ECecu7EGegy3SVslv7GQgnq3EReri3EEest6SZswz3ETeth3FKflk7FOfro6FJfji8FIfin6FRfra6GFguf7PFpyf8TFatf3GAgab3GMgmb3GEgeo4DEdeu6GHgha3GIgib6GRgrc6GLgrl7GDgrd7GPglp7GUgum8GTgtm7GGggy6GNgin3GWgnb3GYguy7HThti7HMhmd8VAvat6HNhnd7HKhkg8HUhun6ISisl6INind2IDidn8IRirn4IQirq4IEirl6IMimn6ILisr4ITita6JMjam7JPjpn8JEjey6JOjor4KZkaz8KEken3KIkir8KPprk8KRkor8KWkwt1KGkgz8LAlao8LVlva6LBlbn4LSlso3LRlbr3LYlby3LIlie6LTltu6LUlux6MOmac8MGmdg3MWmwi3MYmys8MVmdv5MLmli3MTmlt6MHmhl8MQmtq7MRmrt3MUmus3YTmyt3MXmex7FMfsm8MDmda6MCmco6MNmng8MEmne6MSmsr7MAmar3MZmoz3MMmmr8NAnam3NRnru8NPnpl5NLnld6NCncl8NZnzl8NInic7NEner3NGnga3NUniu8NFnfk8MKmkd6MPmnp8NOnor6OMomn1PKpak5PWplw8PSpse4PApan7PGpng8PYpry7PEper7PHphl8PNpcn8PLpol6PTprt6PRpri7QAqat1REreu3ROrou6RUrus6RWrwa3BLblm7SHshn3KNkna7LClca7MFmaf7PMspm7VCvct7WSwsm8SMsmr6STstp3SAsau1SNsen3RSsrb6SCsyc3SLsle3SGsgp8SXsxm7SKsvk6SIsvn6SBslb8SOsom3ZAzaf3GSsgs7SSssd3ESesp6LKlka5SDsdn3SRsur7SJsjm6SEswe6CHche6SYsyr4TWtwn8TJtjk8TZtza3THtha8TLtls8TGtgo3TKtkl8TOton8TTtto7TNtun3TRtur4TMtkm8TCtca7TVtuv8UGuga3UAukr6AEare1GBgbr6USusa7UMumi8UYury7UZuzb8VUvut8VEven7VNvnm8VGvgb7VIvir7WFwlf8EHesh3YEyem4ZMzmb3ZWzwe3';
  const REGION = { 1: ['gcc', 'GCC (Gulf)'], 2: ['india', 'India'], 3: ['africa', 'Africa'], 4: ['me', 'Rest of Middle East'], 5: ['sas', 'South Asia (excl. India)'], 6: ['europe', 'Europe'], 7: ['americas', 'Americas'], 8: ['apac', 'Asia-Pacific (other)'] };
  const REGKEY = Object.fromEntries(Object.values(REGION));
  const CC = {}, BY3 = {};
  let DN = null; try { DN = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { }
  for (let i = 0; i + 6 <= ISO_ROWS.length; i += 6) { const a2 = ISO_ROWS.slice(i, i + 2), a3 = ISO_ROWS.slice(i + 2, i + 5), g = REGION[ISO_ROWS[i + 5]]; let nm = a2; try { nm = (DN && DN.of(a2)) || a2; } catch { } CC[a2] = { code: a2, iso3: a3, group: g ? g[0] : 'apac', name: nm }; BY3[a3] = a2; }
  const flat = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const NAME = {}; for (const c of Object.values(CC)) NAME[flat(c.name)] = c.code;
  Object.entries({ usa: 'US', 'united states of america': 'US', america: 'US', uk: 'GB', 'great britain': 'GB', england: 'GB', 'united kingdom of great britain and northern ireland': 'GB', uae: 'AE', 'u a e': 'AE', 'united arab emirate': 'AE', ksa: 'SA', 'saudi arab': 'SA', saudi: 'SA', turkey: 'TR', turkiye: 'TR', korea: 'KR', 'south korea': 'KR', 'korea republic of': 'KR', 'republic of korea': 'KR', russia: 'RU', 'russian federation': 'RU', iran: 'IR', 'iran islamic republic of': 'IR', vietnam: 'VN', 'viet nam': 'VN', 'ivory coast': 'CI', 'cote d ivoire': 'CI', 'czech republic': 'CZ', czechia: 'CZ', burma: 'MM', myanmar: 'MM', 'dr congo': 'CD', 'democratic republic of the congo': 'CD', 'democratic republic of congo': 'CD', 'congo kinshasa': 'CD', 'congo brazzaville': 'CG', congo: 'CG', tanzania: 'TZ', 'tanzania united republic of': 'TZ', syria: 'SY', laos: 'LA', palestine: 'PS', holland: 'NL', netherlands: 'NL', swaziland: 'SZ', eswatini: 'SZ', macedonia: 'MK', 'north macedonia': 'MK', 'cape verde': 'CV', 'east timor': 'TL', brunei: 'BN', bolivia: 'BO', venezuela: 'VE', moldova: 'MD', 'hong kong': 'HK', 'hong kong sar china': 'HK', taiwan: 'TW', macau: 'MO', 'macao sar china': 'MO', 'united states': 'US', 'bosnia': 'BA', 'trinidad': 'TT', 'st lucia': 'LC', 'myanmar burma': 'MM' }).forEach(([k, v]) => { if (CC[v]) NAME[k] = v; });
  const ccOfName = s => { const k = flat(s); return NAME[k] || null; };

  /* ---------- text helpers ---------- */
  const STOP = new Set('the and for with from that this these those have has had will would could should into out over under after before while about across per via using used use your you our they them their can does not than then what when which who how why are was were been being its it is be to of in on at by an or as if no do we my me near best top buy buying price prices pricing cost supplier suppliers manufacturer manufacturers company companies online shop sale sell dealer dealers vendor vendors services service product products tool tools set kit new used uae ksa uk india dubai abu dhabi riyadh jeddah doha mumbai delhi chennai pune gujarat houston texas lagos middle east gulf africa asia europe usa america'.split(' '));
  for (const c of Object.values(CC)) flat(c.name).split(' ').forEach(w => STOP.add(w));
  const stem = w => (w.length > 4 && /(ches|shes|xes|sses|zes)$/.test(w) ? w.slice(0, -2) : w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y' : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  const toks = s => flat(s).split(' ').filter(w => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w)).map(stem);
  const SLUG_SKIP = new Set('category products product services service blog about us contact knowledge hub media events distributors research development manufacturing quality control case studies catalogues brochures careers industries applications tools en ar fr de es ms'.split(' '));
  const slugToks = p => String(p || '').split('?')[0].split('/').filter(Boolean).filter(s => !SLUG_SKIP.has(s) && !/^[a-z]{2}$/.test(s)).flatMap(s => toks(s.replace(/[-_]+/g, ' ')));
  const titleCase = s => String(s || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  const pathOf = u => { try { return new URL(u, SITE).pathname; } catch { return String(u || '').split('?')[0]; } };
  const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
  const errText = e => String((e && e.message) || e || 'failed').replace(/(key|token|secret)[=:]\s*\S+/gi, '$1=***').slice(0, 240);
  const inc = (o, k, n) => { o[k] = (o[k] || 0) + n; };

  /* ---------- the website: folders, pages and robots.txt, read live ---------- */
  let SITEC = { at: 0, v: null };
  const getText = async (u, ms) => { const r = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'ContentEngine-MarketsCheck/1.0', Accept: 'text/html,application/xml,text/plain' }, signal: AbortSignal.timeout(ms || 20000) }); if (!r.ok) throw new Error(u.replace(SITE, '') + ' answered ' + r.status); return r.text(); };
  const locsOf = x => [...String(x).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1].replace(/&amp;/g, '&'));
  async function site() {
    if (SITEC.v && Date.now() - SITEC.at < 6 * 3600e3) return SITEC.v;
    const idx = await getText(SITE + '/sitemap.xml'); let urls = locsOf(idx);
    if (urls.some(u => /\.xml(\?|$)/i.test(u))) { const subs = urls.filter(u => /\.xml(\?|$)/i.test(u)).slice(0, 12); urls = urls.filter(u => !/\.xml(\?|$)/i.test(u)); for (const s of subs) { try { urls.push(...locsOf(await getText(s))); } catch { } } }
    const folders = {}, cats = new Map(); let root = 0, hreflangInSitemap = false;
    for (const u of urls) {
      const segs = pathOf(u).split('/').filter(Boolean), m = segs[0] && /^[a-z]{2}$/.test(segs[0]) && segs[1] && /^[a-z]{2}$/.test(segs[1]);
      if (!m) { root++; continue; }
      const f = folders[segs[0]] = folders[segs[0]] || { cc: segs[0], langs: {}, pages: 0 }, L = f.langs[segs[1]] = f.langs[segs[1]] || { pages: 0, cats: new Set(), services: new Set(), products: new Set() };
      f.pages++; L.pages++;
      if (segs[2] === 'category' && segs[3]) { L.cats.add(segs[3]); if (!cats.has(segs[3])) cats.set(segs[3], { slug: segs[3], label: titleCase(segs[3]), tok: new Set(toks(segs[3].replace(/-/g, ' '))) }); }
      if (segs[2] === 'services' && segs[3]) L.services.add(segs[3]);
      if (segs[2] === 'products' && segs[3]) L.products.add(segs[3]);
    }
    let robots = [], robotsErr = ''; try { robots = [...(await getText(SITE + '/robots.txt', 10000)).matchAll(/^\s*Disallow:\s*(\S+)/gim)].map(m => m[1]); } catch (e) { robotsErr = errText(e); }
    SITEC = { at: Date.now(), v: { base: SITE, urls: urls.length, root, folders, cats, robots, robotsErr, hreflangInSitemap } }; return SITEC.v;
  }
  const folderOf = (p, S) => { const segs = String(p).split('?')[0].split('/').filter(Boolean); return segs[0] && segs[1] && S.folders[segs[0]] && S.folders[segs[0]].langs[segs[1]] ? '/' + segs[0] + '/' + segs[1] : '/'; };
  const INSPECT = new Map();
  async function inspect(url) {
    const hit = INSPECT.get(url); if (hit && Date.now() - hit.at < 3600e3) return hit.v;
    let v;
    try {
      const r = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'ContentEngine-MarketsCheck/1.0', Accept: 'text/html' }, signal: AbortSignal.timeout(12000) }), body = (await r.text()).slice(0, 400000);
      const attr = (tag, a) => { const m = tag.match(new RegExp('\\b' + a + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i')); return m ? (m[1] != null ? m[1] : m[2]) : ''; };
      const links = [...body.matchAll(/<link\b[^>]*>/gi)].map(m => m[0]), canon = links.find(t => /rel\s*=\s*["']canonical["']/i.test(t)), alts = links.filter(t => /hreflang/i.test(t)).map(t => attr(t, 'hreflang')), html = (body.match(/<html\b[^>]*>/i) || [''])[0], robotsMeta = (body.match(/<meta[^>]+name\s*=\s*["']robots["'][^>]*>/i) || [''])[0];
      const hl = String(r.headers.get('link') || '').match(/hreflang/gi);
      v = { url, status: r.status, final: r.url, lang: attr(html, 'lang'), dir: attr(html, 'dir'), canonical: canon ? attr(canon, 'href') : '', hreflang: alts.concat(hl ? ['(HTTP header)'] : []), noindex: /noindex/i.test(robotsMeta) || /noindex/i.test(r.headers.get('x-robots-tag') || '') };
    } catch (e) { v = { url, status: 0, error: errText(e) }; }
    INSPECT.set(url, { at: Date.now(), v }); return v;
  }
  function pageIssues(c, want) { // want: { lang } for the folder
    const out = []; if (c.status === 0) return ['Could not be fetched: ' + c.error]; if (c.status >= 400) return ['Answers ' + c.status + ' (not found), so it cannot be recommended yet'];
    const cp = c.canonical ? pathOf(c.canonical).replace(/\/$/, '') : null, me = pathOf(c.final || c.url).replace(/\/$/, '');
    if (!c.canonical) out.push('No canonical link'); else if (cp !== me) out.push('Canonical link points to a different page, not to itself');
    if (!c.hreflang.length) out.push('No hreflang tags: search engines are not told which country or language this page is for');
    if (c.noindex) out.push('Marked noindex');
    if (want && want.lang && c.lang && c.lang.slice(0, 2).toLowerCase() !== want.lang) out.push('Page says lang="' + c.lang + '" but the folder is /' + want.lang);
    if (want && want.lang === 'ar' && c.dir && c.dir !== 'rtl') out.push('Arabic page is not right-to-left');
    return out;
  }

  /* ---------- per-country evidence from every source ---------- */
  const mk = cc => ({ cc, ses: 0, eng: 0, users: 0, pSes: 0, pEng: 0, leads: 0, lang: {}, land: {}, views: {}, chan: {}, gClk: 0, gImp: 0, gPos: 0, pClk: 0, pImp: 0, q: new Map(), pg: new Map(), rev: 0, inv: 0, cust: new Map(), grp: {}, ind: {}, seg: {}, itm: {}, itmN: {}, calls: 0, ans: 0, enq: 0, enqSt: {}, enqTk: {}, enqSrc: {} });
  const row = (M, cc) => (M[cc] = M[cc] || mk(cc));
  const ga = rows => rows.map(r => ({ d: r.dimensionValues.map(x => x.value), m: r.metricValues.map(x => +x.value || 0) }));
  async function fromGA4(M, from, to, pf, pt) {
    const cur = [{ startDate: from, endDate: to }], both = pf ? cur.concat([{ startDate: pf, endDate: pt }]) : cur, LIM = 100000, ev = (leadEvents() || ['form_submit', 'phone_click']), parts = {}, lim = [];
    const part = async (n, body) => { try { const r = ga(await ga4Run(Object.assign({ limit: LIM }, body))); if (r.length >= (body.limit || LIM)) lim.push(n); parts[n] = r; } catch (e) { parts[n] = null; parts[n + 'Err'] = errText(e); } };
    await Promise.all([
      part('tot', { dateRanges: both, dimensions: [{ name: 'countryId' }], metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }, { name: 'activeUsers' }], limit: 1000 }),
      part('lang', { dateRanges: cur, dimensions: [{ name: 'countryId' }, { name: 'language' }], metrics: [{ name: 'sessions' }] }),
      part('land', { dateRanges: cur, dimensions: [{ name: 'countryId' }, { name: 'landingPage' }], metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }] }),
      part('views', { dateRanges: cur, dimensions: [{ name: 'countryId' }, { name: 'pagePath' }], metrics: [{ name: 'screenPageViews' }] }),
      part('chan', { dateRanges: cur, dimensions: [{ name: 'countryId' }, { name: 'sessionDefaultChannelGroup' }], metrics: [{ name: 'sessions' }, { name: 'engagedSessions' }], limit: 10000 }),
      part('leads', { dateRanges: cur, dimensions: [{ name: 'countryId' }, { name: 'landingPage' }], metrics: [{ name: 'eventCount' }], dimensionFilter: { filter: { fieldName: 'eventName', inListFilter: { values: ev } } } })
    ]);
    if (!parts.tot) throw new Error(parts.totErr || 'GA4 gave no data');
    const ok = c => c && CC[c.toUpperCase()] ? c.toUpperCase() : null;
    for (const r of parts.tot) { const cc = ok(r.d[0]); if (!cc) continue; const o = row(M, cc), prev = pf && r.d[1] === 'date_range_1'; if (prev) { o.pSes += r.m[0]; o.pEng += r.m[1]; } else { o.ses += r.m[0]; o.eng += r.m[1]; o.users += r.m[2]; } }
    for (const r of parts.lang || []) { const cc = ok(r.d[0]); if (cc) inc(row(M, cc).lang, (r.d[1] || '').split('-')[0].toLowerCase() || '(not set)', r.m[0]); }
    for (const r of parts.land || []) { const cc = ok(r.d[0]); if (!cc) continue; const p = pathOf(r.d[1] || '/'), o = row(M, cc).land[p] = row(M, cc).land[p] || { ses: 0, eng: 0, leads: 0 }; o.ses += r.m[0]; o.eng += r.m[1]; }
    for (const r of parts.views || []) { const cc = ok(r.d[0]); if (cc) inc(row(M, cc).views, pathOf(r.d[1] || '/'), r.m[0]); }
    for (const r of parts.chan || []) { const cc = ok(r.d[0]); if (!cc) continue; const o = row(M, cc).chan[r.d[1]] = row(M, cc).chan[r.d[1]] || { ses: 0, eng: 0 }; o.ses += r.m[0]; o.eng += r.m[1]; }
    for (const r of parts.leads || []) { const cc = ok(r.d[0]); if (!cc) continue; const o = row(M, cc), p = pathOf(r.d[1] || '/'); o.leads += r.m[0]; (o.land[p] = o.land[p] || { ses: 0, eng: 0, leads: 0 }).leads += r.m[0]; }
    const notes = []; for (const k of ['lang', 'land', 'views', 'chan', 'leads']) if (!parts[k]) notes.push(k + ': ' + parts[k + 'Err']); if (lim.length) notes.push('GA4 row limit reached for ' + lim.join(', ') + ' (smallest rows cut)');
    return { countries: parts.tot.filter(r => r.d[1] !== 'date_range_1').length, notes, leadEvents: ev };
  }
  async function fromGSC(M, from, to, pf, pt) {
    const end = iso(Math.min(Date.parse(to), Date.now() - 3 * DAY)); if (end < from) throw new Error('Search Console has no data for this period yet (it runs about 3 days behind).');
    const q = (dims, a, b, lim) => gscQuery({ startDate: a, endDate: b, dimensions: dims, rowLimit: lim }), pend = pf ? iso(Math.min(Date.parse(pt), Date.now() - 3 * DAY)) : '';
    const [tot, qr, pg, pv] = await Promise.all([q(['country'], from, end, 500), q(['country', 'query'], from, end, 25000), q(['country', 'page'], from, end, 25000), pf && pend >= pf ? q(['country'], pf, pend, 500) : Promise.resolve([])]);
    const cc3 = k => BY3[String(k).toLowerCase()] || null;
    for (const r of tot) { const cc = cc3(r.keys[0]); if (!cc) continue; const o = row(M, cc); o.gClk += r.clicks; o.gImp += r.impressions; o.gPos += r.position * r.impressions; }
    for (const r of pv) { const cc = cc3(r.keys[0]); if (!cc) continue; const o = row(M, cc); o.pClk += r.clicks; o.pImp += r.impressions; }
    for (const r of qr) { const cc = cc3(r.keys[0]); if (!cc) continue; const m = row(M, cc).q, e = m.get(r.keys[1]) || { clicks: 0, impr: 0, posW: 0 }; e.clicks += r.clicks; e.impr += r.impressions; e.posW += r.position * r.impressions; m.set(r.keys[1], e); }
    for (const r of pg) { const cc = cc3(r.keys[0]); if (!cc) continue; const m = row(M, cc).pg, k = pathOf(r.keys[1]), e = m.get(k) || { clicks: 0, impr: 0 }; e.clicks += r.clicks; e.impr += r.impressions; m.set(k, e); }
    const notes = []; if (qr.length >= 25000 || pg.length >= 25000) notes.push('Search Console returned its 25,000-row limit; the smallest rows are cut'); if (end < to) notes.push('Search Console data ends ' + end + ' (about 3 days behind)');
    notes.push('Search Console hides rare queries, so query rows add up to less than the country total');
    return { countries: tot.length, notes, end };
  }
  async function fromERP(M, from, to) {
    const get = async (fields, filters) => (await erpGet('/api/resource/Sales Invoice', { fields: JSON.stringify(fields), filters: JSON.stringify(filters), limit_page_length: 0 })).data || [];
    const flt = [['docstatus', '=', 1], ['posting_date', '>=', from], ['posting_date', '<=', to]], base = ['name', 'customer', 'customer_name', 'posting_date', 'territory', 'customer_group', 'is_return'];
    let inv, amt = 'base_net_total'; try { inv = await get(base.concat(['base_net_total']), flt); } catch { amt = 'net_total'; inv = await get(base.concat(['net_total']), flt); }
    const notes = []; let cfields = ['name', 'customer_name', 'territory', 'customer_group', 'industry', 'market_segment', 'customer_primary_address'], cust = null;
    for (const set of [cfields, ['name', 'customer_name', 'territory', 'customer_group', 'industry', 'market_segment'], ['name', 'customer_name', 'territory', 'customer_group']]) { try { cust = (await erpGet('/api/resource/Customer', { fields: JSON.stringify(set), limit_page_length: 0 })).data || []; cfields = set; break; } catch { } }
    if (!cust) { cust = []; notes.push('Customer list could not be read, so buyers are described by the invoice only'); }
    const adr = new Map(); if (cfields.includes('customer_primary_address')) { try { for (const a of (await erpGet('/api/resource/Address', { fields: JSON.stringify(['name', 'country']), limit_page_length: 0 })).data || []) adr.set(a.name, a.country); } catch { notes.push('Addresses could not be read, so territory is used for the country'); } } else notes.push('Customer has no primary address field here, so territory is used for the country');
    const cm = new Map(cust.map(c => [c.name, c])), ccOf = (i) => { const c = cm.get(i.customer) || {}; return ccOfName(adr.get(c.customer_primary_address)) || ccOfName(i.territory) || ccOfName(c.territory); };
    const byInv = new Map(); let unresolved = 0, unresolvedRev = 0, tot = 0;
    for (const i of inv) {
      const a = (+i[amt] || 0) * (i.is_return ? -1 : 1); tot += a; const cc = ccOf(i); if (!cc) { unresolved++; unresolvedRev += a; continue; }
      const o = row(M, cc), c = cm.get(i.customer) || {}; o.rev += a; if (!i.is_return) o.inv++; byInv.set(i.name, cc);
      const e = o.cust.get(i.customer) || { name: i.customer_name || i.customer, rev: 0, grp: i.customer_group || c.customer_group || '', ind: c.industry || '', seg: c.market_segment || '' }; e.rev += a; o.cust.set(i.customer, e);
      if (a > 0) { const g = i.customer_group || c.customer_group, n = c.industry, s = c.market_segment; if (g) inc(o.grp, g, a); if (n) inc(o.ind, n, a); if (s) inc(o.seg, s, a); }
    }
    let itemsOk = true; try {
      const names = [...byInv.keys()].slice(0, 3000);
      for (let i = 0; i < names.length; i += 120) {
        const rows = (await erpGet('/api/resource/Sales Invoice Item', { parent: 'Sales Invoice', fields: JSON.stringify(['parent', 'item_name', 'item_group', 'base_net_amount']), filters: JSON.stringify([['parent', 'in', names.slice(i, i + 120)]]), limit_page_length: 0 })).data || [];
        for (const it of rows) { const o = row(M, byInv.get(it.parent)), k = it.item_group || it.item_name; if (k && +it.base_net_amount > 0) { inc(o.itm, k, +it.base_net_amount); inc(o.itmN, k, 1); } }
      }
    } catch (e) { itemsOk = false; notes.push('Items sold could not be read (' + errText(e) + ')'); }
    const withInd = cust.filter(c => c.industry).length, withSeg = cust.filter(c => c.market_segment).length;
    notes.push('Customer group is used for every invoice; industry is set on ' + withInd + ' of ' + cust.length + ' customers and market segment on ' + withSeg);
    if (unresolved) notes.push(unresolved + ' of ' + inv.length + ' invoices have no country that can be read (address or territory), so they are left out of every location');
    return { invoices: inv.length, countries: Object.keys(M).filter(k => M[k].rev).length, notes, itemsOk, amount: amt };
  }
  async function fromRuno(M, from, to) {
    const notes = []; let calls = 0, enq = 0, skipped = 0;
    try { const rc = await runoCalls(); for (const x of rc.list || []) { if (x.d < from || x.d > to) continue; const cc = ccOfName(x.rg); if (!cc) { skipped++; continue; } const o = row(M, cc); o.calls++; if (x.du > 0) o.ans++; calls++; } notes.push('Calls: the last 30 days only, country from the phone prefix'); } catch (e) { notes.push('Calls unavailable: ' + errText(e)); }
    try { const ix = await runoInteractions(); for (const x of ix) { if (x.d < from || x.d > to) continue; const cc = ccOfName(x.country); if (!cc) { skipped++; continue; } const o = row(M, cc); o.enq++; enq++; if (x.status) inc(o.enqSt, x.status, 1); if (x.source) inc(o.enqSrc, x.source, 1); if (x.tk) inc(o.enqTk, x.tk, 1); } notes.push('Enquiries: the last 90 days only, country from the CRM company address'); } catch (e) { notes.push('Enquiries unavailable: ' + errText(e)); }
    const failed = notes.filter(n => /unavailable/.test(n)); if (failed.length === 2) throw new Error(failed.map(n => n.replace(/ unavailable: /, ': ')).join('; '));
    if (skipped) notes.push(skipped + ' calls or enquiries have no country that can be read and are left out');
    if (!calls && !enq && !failed.length) notes.push('No calls or enquiries fall in this period');
    return { calls, enquiries: enq, notes };
  }

  /* ---------- cache ----------
     Reading all five sources takes up to a minute, so a period is read once and then kept:
       - saved to data/geo-cache.json, so a restart does not lose it
       - served at once while it is under an hour old (5 minutes if a source had failed, so that source is tried again soon)
       - after that the saved copy is still served at once and a fresh read happens in the background (no one waits)
       - "Refresh from sources" (fresh=1) reads again and waits
       - the periods people use (last 30 days on the page, last 90 days for the API) are read ahead every 15 minutes
     A read that came back worse than the saved copy (a source failed this time) does not replace it. */
  const FRESH = 3600e3, RETRY = 300e3, KEEP = 24 * 3600e3, MAXKEYS = 8, FILE = ctx.dataDir ? require('path').join(ctx.dataDir, 'geo-cache.json') : null, fsx = require('fs');
  const CACHE = new Map(), FLY = new Map();
  const enc = (k, v) => v instanceof Map ? { __map: [...v] } : v instanceof Set ? { __set: [...v] } : v;
  const dec = (k, v) => v && typeof v === 'object' && v.__map ? new Map(v.__map) : v && typeof v === 'object' && v.__set ? new Set(v.__set) : v;
  const failedN = v => Object.values(v.src || {}).filter(s => !s.ok).length, keyOf = (from, to, pf, pt) => [from, to, pf || '', pt || ''].join('|');
  const ttlOf = e => (failedN(e.v) ? RETRY : FRESH);
  let saveT = null;
  async function saveNow() { if (!FILE) return; try { const tmp = FILE + '.tmp'; await fsx.promises.writeFile(tmp, JSON.stringify([...CACHE], enc)); await fsx.promises.rename(tmp, FILE); } catch { } }
  function persist() { if (!FILE || saveT) return; saveT = setTimeout(() => { saveT = null; saveNow(); }, 3000); if (saveT.unref) saveT.unref(); }
  if (FILE) { try { for (const [k, e] of JSON.parse(fsx.readFileSync(FILE, 'utf8'), dec)) if (e && e.v && e.v.M && e.v.src && Date.now() - e.at < KEEP) CACHE.set(k, e); } catch { } }

  function fetchNew(key, from, to, pf, pt) {
    if (FLY.has(key)) return FLY.get(key);
    const old = CACHE.get(key); if (old) old.tried = Date.now();
    const p = (async () => {
      const M = {}, src = {};
      const run = async (id, label, fn) => { const t0 = Date.now(); try { const meta = await withTimeout(fn(), 100000, label + ' took too long; open the tab again in a minute'); src[id] = Object.assign({ ok: true, label, secs: r1((Date.now() - t0) / 1000) }, meta); } catch (e) { src[id] = { ok: false, label, error: errText(e) }; } };
      let S = null; await Promise.all([
        run('ga4', 'GA4', () => fromGA4(M, from, to, pf, pt)), run('gsc', 'Search Console', () => fromGSC(M, from, to, pf, pt)),
        run('erp', 'ERP Next', () => fromERP(M, from, to)), run('runo', 'Runo', () => fromRuno(M, from, to)),
        run('site', 'Website', async () => { S = await site(); return { folders: Object.keys(S.folders).length, pages: S.urls, notes: S.robotsErr ? ['robots.txt: ' + S.robotsErr] : [] }; })
      ]);
      const v = { M, src, S, from, to, pf, pt, at: Date.now() }, cur = CACHE.get(key);
      if (!cur || Date.now() - cur.at >= KEEP || failedN(v) <= failedN(cur.v)) {
        CACHE.set(key, { at: v.at, used: cur ? cur.used : Date.now(), tried: Date.now(), v });
        while (CACHE.size > MAXKEYS) { let o = null; for (const [k, e] of CACHE) if (k !== key && (!o || (e.used || 0) < (CACHE.get(o).used || 0))) o = k; CACHE.delete(o); }
        persist();
      } else cur.tried = Date.now();
      return v;
    })().finally(() => FLY.delete(key));
    FLY.set(key, p); return p;
  }
  async function load(from, to, pf, pt, fresh) {
    const key = keyOf(from, to, pf, pt), hit = CACHE.get(key), now = Date.now();
    if (hit) hit.used = now;
    if (!fresh && hit && now - hit.at < KEEP) {
      if (now - hit.at >= ttlOf(hit) && now - (hit.tried || 0) >= RETRY) fetchNew(key, from, to, pf, pt).catch(() => { });
      return hit.v;
    }
    return fetchNew(key, from, to, pf, pt);
  }
  /* read ahead: the two default periods and the few recent ones people asked for, one at a time so the sources are not hit together */
  let warming = false;
  async function warm() {
    if (warming) return; warming = true;
    try {
      const n = Date.now(), d = k => iso(n - k * DAY), want = new Map();
      const add = (f, t, a, b) => want.set(keyOf(f, t, a, b), [f, t, a, b]);
      add(d(29), d(0), d(59), d(30)); /* the page: last 30 days against the 30 before */
      add(d(89), d(1), d(179), d(90)); /* the API: last 90 days, ending yesterday, against the 90 before */
      [...CACHE].filter(([, e]) => n - (e.used || 0) < 3 * DAY).sort((a, b) => b[1].used - a[1].used).slice(0, 3).forEach(([k]) => { const x = k.split('|'); want.set(k, [x[0], x[1], x[2], x[3]]); });
      for (const [k, a] of want) { const e = CACHE.get(k); if (e && n - e.at < ttlOf(e) - 16 * 60e3 && !failedN(e.v)) continue; if (e && failedN(e.v) && n - e.at < RETRY) continue; try { await fetchNew(k, ...a); } catch { } }
    } finally { warming = false; }
  }
  if (ctx.dataDir) { const a = setTimeout(warm, 20000), b = setInterval(warm, 15 * 60e3); if (a.unref) a.unref(); if (b.unref) b.unref(); }

  /* ---------- combine countries into one location ---------- */
  function merge(M, codes) {
    const A = mk(codes ? codes.join(',') : 'ALL'), addO = (a, b) => { for (const k in b) a[k] = (a[k] || 0) + b[k]; };
    for (const cc of codes || Object.keys(M)) {
      const o = M[cc]; if (!o) continue;
      for (const k of ['ses', 'eng', 'users', 'pSes', 'pEng', 'leads', 'gClk', 'gImp', 'gPos', 'pClk', 'pImp', 'rev', 'inv', 'calls', 'ans', 'enq']) A[k] += o[k];
      for (const k of ['lang', 'views', 'grp', 'ind', 'seg', 'itm', 'itmN', 'enqSt', 'enqTk', 'enqSrc']) addO(A[k], o[k]);
      for (const [p, v] of Object.entries(o.land)) { const e = A.land[p] = A.land[p] || { ses: 0, eng: 0, leads: 0 }; e.ses += v.ses; e.eng += v.eng; e.leads += v.leads; }
      for (const [c, v] of Object.entries(o.chan)) { const e = A.chan[c] = A.chan[c] || { ses: 0, eng: 0 }; e.ses += v.ses; e.eng += v.eng; }
      for (const [q, v] of o.q) { const e = A.q.get(q) || { clicks: 0, impr: 0, posW: 0 }; e.clicks += v.clicks; e.impr += v.impr; e.posW += v.posW; A.q.set(q, e); }
      for (const [p, v] of o.pg) { const e = A.pg.get(p) || { clicks: 0, impr: 0 }; e.clicks += v.clicks; e.impr += v.impr; A.pg.set(p, e); }
      for (const [c, v] of o.cust) { const e = A.cust.get(c + '|' + cc) || { name: v.name, rev: 0, grp: v.grp, ind: v.ind, seg: v.seg, cc }; e.rev += v.rev; A.cust.set(c + '|' + cc, e); }
    }
    return A;
  }
  const activeCodes = M => Object.keys(M).filter(k => { const o = M[k]; return o.ses || o.gClk || o.gImp || o.rev || o.enq || o.calls; });

  /* ---------- profile of a location: what it searches, reads and buys, as weighted words ---------- */
  function profile(A, S, tkName) {
    const items = [];
    for (const [q, o] of A.q) { if (/tritorc/i.test(q)) continue; const t = toks(q); if (t.length) items.push({ k: 'search', label: q, t, w: o.clicks * 4 + o.impr, clicks: o.clicks, impr: o.impr, pos: o.impr ? o.posW / o.impr : 0 }); }
    for (const [p, n] of Object.entries(A.views)) { const t = slugToks(p); if (t.length) items.push({ k: 'site', label: p, t, w: n, views: n }); }
    for (const [map, kind] of [[A.grp, 'customer group'], [A.ind, 'industry'], [A.seg, 'market segment']]) for (const [g, rev] of Object.entries(map)) { const t = toks(g); if (t.length) items.push({ k: 'buyers', label: g, kind, t, w: rev, rev }); }
    for (const [g, rev] of Object.entries(A.itm)) { const t = toks(g); if (t.length) items.push({ k: 'items', label: g, t, w: rev, rev, n: A.itmN[g] || 0 }); }
    for (const [tk, n] of Object.entries(A.enqTk)) { const t = toks(tkName[tk] || tk.replace(/-/g, ' ')); if (t.length) items.push({ k: 'crm', label: tkName[tk] || tk, t, w: n, n }); }
    const tot = {}; items.forEach(i => { tot[i.k] = (tot[i.k] || 0) + i.w; });
    const present = Object.keys(tot).filter(k => tot[k] > 0), sw = present.reduce((a, k) => a + HEUR.srcWeight[k], 0), terms = new Map();
    for (const i of items) { if (!tot[i.k]) continue; i.share = (HEUR.srcWeight[i.k] / sw) * i.w / tot[i.k]; for (const t of i.t) terms.set(t, (terms.get(t) || 0) + i.share / i.t.length); }
    return { terms, items, present };
  }
  /* personas from the library, as weighted word vectors */
  let PV = { sig: '', list: [], idf: new Map() };
  function personas(K) {
    if (PV.sig === K.sig) return PV;
    const list = [], add = (type, o, parts) => { const tf = new Map(); for (const [text, w] of parts) toks(text).forEach(t => tf.set(t, (tf.get(t) || 0) + w)); list.push({ type, id: o.id, name: o.name, o, tf }); };
    (K.segments || []).forEach(s => add('segment', s, [[s.name, 6], [(s.vocab || []).join(' '), 3], [s.customer.map(c => c.text).join(' '), 1], [s.doubts.map(d => d.q).join(' '), 1.5], [s.angles.join(' '), 2], [s.hurdles.map(h => h.h).join(' '), .5]]));
    (K.industries || []).forEach(s => add('industry', s, [[s.name, 6], [s.challenges.map(c => c.title).join(' '), 3], [s.questions.map(q => q.q).join(' '), 1.5], [s.angles.join(' '), 2], [s.challenges.map(c => c.why + ' ' + c.method).join(' '), .5]]));
    const df = new Map(); list.forEach(p => p.tf.forEach((_, t) => df.set(t, (df.get(t) || 0) + 1)));
    const idf = new Map(); df.forEach((n, t) => idf.set(t, Math.log(1 + list.length / n)));
    list.forEach(p => { let n = 0; p.v = new Map(); p.tf.forEach((c, t) => { const x = (1 + Math.log(c)) * idf.get(t); p.v.set(t, x); n += x * x; }); n = Math.sqrt(n) || 1; p.v.forEach((x, t) => p.v.set(t, x / n)); });
    PV = { sig: K.sig, list, idf }; return PV;
  }
  function score(prof, P, idf) { // cosine between the location's known-word profile and the persona
    let n = 0; const vec = new Map(); prof.terms.forEach((w, t) => { if (idf.has(t)) { const x = w * idf.get(t); vec.set(t, x); n += x * x; } }); n = Math.sqrt(n); if (!n) return { s: 0, vec, n: 0 };
    let s = 0; vec.forEach((x, t) => { const pv = P.v.get(t); if (pv) s += (x / n) * pv; }); return { s, vec, n };
  }
  const overlapW = (tokens, vec) => { let s = 0; for (const t of tokens) s += vec.get(t) || 0; return s; };
  /* words shared by an evidence item, the location's profile AND this persona's own document: what makes the item evidence FOR this persona */
  const overlapJ = (tokens, vec, pv) => { let s = 0; for (const t of tokens) { const a = vec.get(t), b = pv.get(t); if (a && b) s += a * b; } return s; };

  /* ---------- the analysis for one location ---------- */
  const confOf = A => { const strong = A.gImp >= HEUR.minImpr * 5 || A.ses >= HEUR.minSessions * 5 || A.inv >= HEUR.minInvoices * 4, ok = A.gImp >= HEUR.minImpr || A.ses >= HEUR.minSessions || A.inv >= HEUR.minInvoices; return strong ? 'good' : ok ? 'fair' : (A.gImp || A.ses || A.rev || A.enq) ? 'thin' : 'none'; };
  const pct = (a, b) => (b ? a / b : 0);
  /* the website category a set of words belongs to: at least half of the category's own words must appear, the closest fit wins */
  function bestCat(tk, cats) { let b = null, br = 0, bo = 0; for (const c of cats) { if (!c.tok.size) continue; let o = 0; for (const t of tk) if (c.tok.has(t)) o++; const r = o / c.tok.size; if (o >= 1 && r >= .5 && (r > br || (r === br && o > bo))) { b = c; br = r; bo = o; } } return b; }
  function topics(A, G, S) { // product lines = the website's own category pages; demand from queries, page views and sales
    const cats = S ? [...S.cats.values()] : [], best = tk => bestCat(tk, cats);
    const calc = X => { const m = new Map(), get = c => { let e = m.get(c.slug); if (!e) m.set(c.slug, e = { slug: c.slug, label: c.label, impr: 0, clicks: 0, views: 0, rev: 0, q: [] }); return e; }, other = { impr: 0, views: 0, rev: 0 };
      for (const [q, o] of X.q) { if (/tritorc/i.test(q)) continue; const c = best(toks(q)); if (c) { const e = get(c); e.impr += o.impr; e.clicks += o.clicks; e.q.push({ q, impr: o.impr }); } else other.impr += o.impr; }
      for (const [p, n] of Object.entries(X.views)) { const sg = p.split('/').filter(Boolean), i = sg.indexOf('category'), c = i >= 0 && sg[i + 1] ? cats.find(x => x.slug === sg[i + 1]) : best(slugToks(p)); if (c) get(c).views += n; else other.views += n; }
      for (const [g, rev] of Object.entries(X.itm)) { const c = best(toks(g)); if (c) get(c).rev += rev; else other.rev += rev; }
      const T = { impr: 0, views: 0, rev: 0 }; m.forEach(e => { T.impr += e.impr; T.views += e.views; T.rev += e.rev; }); T.impr += other.impr; T.views += other.views; T.rev += other.rev;
      const W = { impr: HEUR.srcWeight.search, views: HEUR.srcWeight.site, rev: HEUR.srcWeight.items }, act = Object.keys(W).filter(k => T[k] > 0), sw = act.reduce((a, k) => a + W[k], 0) || 1;
      m.forEach(e => { e.share = act.reduce((a, k) => a + W[k] * pct(e[k], T[k]), 0) / sw; e.shImpr = pct(e.impr, T.impr); e.shViews = pct(e.views, T.views); e.shRev = pct(e.rev, T.rev); }); return { m, T, other }; };
    const L = calc(A), Gl = G === A ? L : calc(G); return { rows: [...L.m.values()].filter(e => e.share > 0).map(e => { const g = Gl.m.get(e.slug); e.lift = g && g.share > 0 && A !== G && confOf(A) !== 'thin' && confOf(A) !== 'none' ? e.share / g.share : null; e.q.sort((a, b) => b.impr - a.impr); e.q = e.q.slice(0, 3).map(x => x.q); return e; }).sort((a, b) => b.share - a.share), unmatched: L.other };
  }

  const NORTH_AF = new Set(['DZ', 'MA', 'TN', 'LY', 'EG', 'MR', 'SD']);
  const hubFor = (c, S) => { const g = c.group, pick = g === 'gcc' || g === 'me' ? 'ae' : g === 'india' || g === 'sas' ? 'in' : g === 'africa' ? (NORTH_AF.has(c.code) ? 'dz' : 'ng') : g === 'europe' ? 'de' : g === 'americas' ? (c.code === 'US' || c.code === 'CA' ? 'us' : 'mx') : 'my'; return S.folders[pick] ? pick : null; };
  function folderPlan(code, o, S, ranks) {
    const c = CC[code], lc = code.toLowerCase(), own = S.folders[lc], route = {}, srch = {}; let rt = 0, st = 0;
    for (const [p, v] of Object.entries(o.land)) { const f = folderOf(p, S); inc(route, f, v.ses); rt += v.ses; }
    for (const [p, v] of o.pg) { const f = folderOf(p, S); inc(srch, f, v.clicks); st += v.clicks; }
    const langTot = Object.values(o.lang).reduce((a, b) => a + b, 0), langs = Object.entries(o.lang).filter(([l]) => l !== '(not set)').sort((a, b) => b[1] - a[1]).map(([l, n]) => ({ lang: l, ses: n, share: pct(n, langTot) }));
    const share = f => (rt ? route[f] / rt : 0), mix = Object.entries(route).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([f, n]) => ({ folder: f, ses: n, share: pct(n, rt) }));
    const out = { code, name: c.name, group: REGKEY[c.group], sessions: o.ses, searchClicks: o.gClk, hasFolder: !!own, folderLangs: own ? Object.entries(own.langs).map(([l, v]) => ({ lang: l, pages: v.pages })) : [], route: mix, languages: langs.slice(0, 4), why: [], issues: [], primary: '', also: [], newFolder: null, hub: null };
    const wantLang = (cc) => { const f = S.folders[cc]; return f ? Object.keys(f.langs) : []; };
    if (own) {
      const have = wantLang(lc), prime = have.includes('en') ? 'en' : have[0]; out.primary = '/' + lc + '/' + prime;
      out.also = langs.filter(l => l.lang !== prime && have.includes(l.lang) && l.share >= HEUR.langShare && l.ses >= HEUR.langMinSessions).map(l => '/' + lc + '/' + l.lang);
      const own1 = Object.entries(route).filter(([f]) => f.startsWith('/' + lc + '/')).reduce((a, [, n]) => a + n, 0), ownShare = pct(own1, rt);
      out.why.push('/' + lc + ' exists with ' + have.map(l => l + ' (' + own.langs[l].pages + ' pages)').join(', ') + '.');
      if (rt >= HEUR.minSessions) { out.ownShare = ownShare; if (ownShare < HEUR.ownFolderMin) out.issues.push('Only ' + r0(ownShare * 100) + '% of ' + c.name + ' visitors land inside /' + lc + '; ' + mix.filter(m => !m.folder.startsWith('/' + lc + '/')).slice(0, 2).map(m => r0(m.share * 100) + '% land on ' + (m.folder === '/' ? 'the root site' : m.folder)).join(' and ') + '. Content published in /' + lc + ' will miss most of them until the entry pages are fixed.'); else out.why.push(r0(ownShare * 100) + '% of ' + c.name + ' visitors already land inside /' + lc + '.'); }
      for (const l of langs) if (l.lang !== 'en' && l.share >= HEUR.langShare && l.ses >= HEUR.langMinSessions) { if (!have.includes(l.lang)) { const elsewhere = Object.values(S.folders).filter(f => f.langs[l.lang]).map(f => '/' + f.cc + '/' + l.lang); out.issues.push(r0(l.share * 100) + '% of ' + c.name + ' visitors browse in ' + l.lang + ' but /' + lc + ' has no ' + l.lang + (elsewhere.length ? ' (it exists in ' + elsewhere.slice(0, 3).join(', ') + ')' : ' and no folder has it')); } else out.why.push(r0(l.share * 100) + '% browse in ' + l.lang + ': publish there too (/' + lc + '/' + l.lang + ').'); }
    } else {
      const obs = {}; for (const [f, n] of Object.entries(route)) if (f !== '/') inc(obs, f.split('/')[1], pct(n, rt) * .5); for (const [f, n] of Object.entries(srch)) if (f !== '/') inc(obs, f.split('/')[1], pct(n, st) * .5);
      const top = Object.entries(obs).sort((a, b) => b[1] - a[1])[0], tot = (rt ? .5 : 0) + (st ? .5 : 0), obsShare = top && tot ? top[1] / tot : 0;
      let hub = null, how = '';
      if (top && obsShare >= HEUR.hubShare) { hub = top[0]; how = r0(obsShare * 100) + '% of ' + c.name + ' traffic (visits and search clicks) already goes to /' + hub; } else { hub = hubFor(c, S); if (hub) how = 'no folder holds a clear share of ' + c.name + ' traffic yet, so the nearest hub by region is used (an assumption, not measured)'; }
      out.hub = hub;
      if (hub) { const have = wantLang(hub), pl = langs.find(l => have.includes(l.lang) && l.share >= HEUR.langShare && l.lang !== 'en'), prime = have.includes('en') ? 'en' : have[0]; out.primary = '/' + hub + '/' + prime; if (pl) out.also.push('/' + hub + '/' + pl.lang); out.why.push('/' + lc + ' does not exist. Publish in /' + hub + ': ' + how + '.'); } else { out.primary = '/'; out.why.push('/' + lc + ' does not exist and no regional folder fits; use the root site.'); }
      for (const l of langs) if (l.lang !== 'en' && l.share >= HEUR.langShare && l.ses >= HEUR.langMinSessions) out.why.push(r0(l.share * 100) + '% of ' + c.name + ' visitors browse in ' + l.lang + (Object.values(S.folders).some(f => f.langs[l.lang]) ? ': ' + Object.values(S.folders).filter(f => f.langs[l.lang]).map(f => '/' + f.cc + '/' + l.lang).slice(0, 3).join(', ') + ' carry that language.' : ': no folder carries it.'));
      const rk = ranks.get(code); if (rk && rk.rank <= HEUR.newFolderTopN && o.ses >= HEUR.newFolderMinSessions && rk.share >= HEUR.newFolderMinShare) out.newFolder = { suggest: '/' + lc + '/en', rank: rk.rank, of: rk.of, reason: c.name + ' is #' + rk.rank + ' of ' + rk.of + ' countries with traffic but no folder: ' + N(o.ses) + ' visits (' + r1(rk.share * 100) + '% of all) and ' + N(o.gClk) + ' search clicks in this period.' };
    }
    return out;
  }
  const N = n => Math.round(n).toLocaleString('en-US');

  async function analyse(q) {
    const from = q.from, to = q.to, pf = q.pf || '', pt = q.pt || '', V = await load(from, to, pf, pt, !!q.fresh), M = V.M, S = V.S;
    const active = activeCodes(M), all = merge(M, null);
    /* location list: regions and countries that have any data */
    const sesAll = all.ses || 0, locs = [{ code: 'ALL', kind: 'all', name: 'All markets' }];
    const regionsHave = new Map(); for (const cc of active) { const g = CC[cc].group; regionsHave.set(g, (regionsHave.get(g) || []).concat(cc)); }
    for (const [k, v] of Object.entries(REGION)) { const h = regionsHave.get(v[0]); if (h) { const a = merge(M, h); locs.push({ code: v[0], kind: 'region', name: v[1], sessions: a.ses, clicks: a.gClk, sales: a.rev, enq: a.enq, countries: h.length }); } }
    const cLocs = active.map(cc => { const o = M[cc]; return { code: cc, kind: 'country', name: CC[cc].name, group: CC[cc].group, sessions: o.ses, clicks: o.gClk, sales: o.rev, enq: o.enq, hasFolder: !!(S && S.folders[cc.toLowerCase()]) }; }).sort((a, b) => (b.sessions + b.clicks) - (a.sessions + a.clicks) || b.sales - a.sales);
    const loc = String(q.loc || 'ALL'); let codes = null, label = 'All markets', kind = 'all';
    if (CC[loc.toUpperCase()] && loc.length === 2 && loc === loc.toUpperCase()) { codes = [loc]; label = CC[loc].name; kind = 'country'; } else if (REGKEY[loc]) { codes = active.filter(cc => CC[cc].group === loc); label = REGKEY[loc]; kind = 'region'; }
    const A = codes ? merge(M, codes) : all, bundle = { heur: HEUR, loc: { code: kind === 'all' ? 'ALL' : loc, name: label, kind, countries: (codes || active).length }, period: { from, to, pf, pt }, sources: V.src, locations: locs.concat(cLocs), cachedAt: new Date(V.at).toISOString(), refreshing: FLY.has(keyOf(from, to, pf, pt)) };
    const conf = confOf(A); bundle.confidence = conf;
    bundle.kpis = { sessions: A.ses, prevSessions: pf ? A.pSes : null, engagedRate: pct(A.eng, A.ses), leads: A.leads, clicks: A.gClk, prevClicks: pf ? A.pClk : null, impressions: A.gImp, position: A.gImp ? r1(A.gPos / A.gImp) : null, sales: A.rev, invoices: A.inv, customers: A.cust.size, calls: A.calls, answered: A.ans, enquiries: A.enq, shareSessions: pct(A.ses, sesAll), shareSales: pct(A.rev, all.rev), shareClicks: pct(A.gClk, all.gClk) };
    bundle.channels = Object.entries(A.chan).map(([c, v]) => ({ channel: c, sessions: v.ses, share: pct(v.ses, A.ses), engaged: pct(v.eng, v.ses) })).sort((a, b) => b.sessions - a.sessions).slice(0, 6);
    const langTot = Object.values(A.lang).reduce((a, b) => a + b, 0); bundle.languages = Object.entries(A.lang).filter(([l]) => l !== '(not set)').map(([l, n]) => ({ lang: l, sessions: n, share: pct(n, langTot) })).sort((a, b) => b.sessions - a.sessions).slice(0, 6);
    bundle.buyers = { groups: [[A.grp, 'Customer group'], [A.ind, 'Industry'], [A.seg, 'Market segment']].map(([m, kind2]) => ({ kind: kind2, rows: Object.entries(m).map(([k, v]) => ({ name: k, sales: v, share: pct(v, A.rev) })).sort((a, b) => b.sales - a.sales).slice(0, 6) })).filter(g => g.rows.length), items: Object.entries(A.itm).map(([k, v]) => ({ name: k, sales: v, share: pct(v, A.rev) })).sort((a, b) => b.sales - a.sales).slice(0, 6), top: [...A.cust.values()].sort((a, b) => b.rev - a.rev).slice(0, 6).map(c => ({ name: c.name, sales: c.rev, group: c.grp, industry: c.ind, country: CC[c.cc] ? CC[c.cc].name : '' })) };
    bundle.enquiries = { status: Object.entries(A.enqSt).sort((a, b) => b[1] - a[1]).slice(0, 6), source: Object.entries(A.enqSrc).sort((a, b) => b[1] - a[1]).slice(0, 5), topics: Object.entries(A.enqTk).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => [tkLabel[k] || k, n]) };
    /* queries */
    bundle.queries = [...A.q.entries()].map(([k, o]) => ({ q: k, impr: o.impr, clicks: o.clicks, pos: o.impr ? r1(o.posW / o.impr) : 0, brand: /tritorc/i.test(k) })).sort((a, b) => b.impr - a.impr).slice(0, 40);
    /* topics (product lines) with demand here and, when it is a country or region, the lift against all markets */
    const T = S ? topics(A, all, S) : { rows: [], unmatched: {} }; bundle.topics = T.rows.slice(0, 10);
    if (S) { const cl = [...S.cats.values()], tag = q2 => { const c = bestCat(toks(q2), cl); return c ? c.label : ''; }; bundle.queries.forEach(x => { x.topic = x.brand ? 'Brand' : tag(x.q); x.flag = x.brand ? '' : x.pos >= 8 && x.pos <= 20 && x.impr >= 30 ? 'quick win' : x.pos > 20 && x.impr >= 30 ? 'not visible' : ''; }); }
    /* folders, per country in this location */
    const sh = S ? new Map() : null; if (S) { const nofold = active.filter(cc => !S.folders[cc.toLowerCase()] && M[cc].ses > 0).sort((a, b) => M[b].ses - M[a].ses); nofold.forEach((cc, i) => sh.set(cc, { rank: i + 1, of: nofold.length, share: pct(M[cc].ses, sesAll) })); }
    const scope = (codes || active).filter(cc => M[cc] && (M[cc].ses || M[cc].gClk)).sort((a, b) => (M[b].ses + M[b].gClk) - (M[a].ses + M[a].gClk)).slice(0, codes ? 12 : 15);
    bundle.folders = S ? scope.map(cc => folderPlan(cc, M[cc], S, sh)) : [];
    bundle.site = S ? { base: S.base, folders: Object.values(S.folders).map(f => ({ folder: '/' + f.cc, langs: Object.entries(f.langs).map(([l, v]) => ({ lang: l, pages: v.pages, categories: v.cats.size, services: v.services.size })), pages: f.pages })).sort((a, b) => b.pages - a.pages), root: S.root, hreflangInSitemap: S.hreflangInSitemap } : null;
    /* live checks of the pages we are about to recommend */
    const primaries = [...new Set(bundle.folders.slice(0, 3).flatMap(f => [f.primary].concat(f.also)).filter(Boolean))].slice(0, 4), urls = new Set(); primaries.forEach(p => urls.add(SITE + (p === '/' ? '' : p)));
    const lead = bundle.folders[0], prim = lead && lead.primary !== '/' ? lead.primary : '';
    if (S && prim) { const [, cc, lg] = prim.split('/'); for (const t of bundle.topics.slice(0, 3)) { const L = S.folders[cc] && S.folders[cc].langs[lg]; t.inFolder = !!(L && L.cats.has(t.slug)); t.url = SITE + prim + '/category/' + t.slug; t.folder = prim; if (!t.inFolder) t.elsewhere = Object.values(S.folders).filter(f => Object.values(f.langs).some(l => l.cats.has(t.slug))).map(f => '/' + f.cc).slice(0, 4); else urls.add(t.url); } bundle.topics.slice(3).forEach(t => { const L = S.folders[cc] && S.folders[cc].langs[lg]; t.inFolder = !!(L && L.cats.has(t.slug)); t.folder = prim; }); }
    bundle.checks = S ? (await Promise.all([...urls].slice(0, 8).map(async u => { const c = await inspect(u), m = pathOf(u).split('/').filter(Boolean); return Object.assign({}, c, { issues: pageIssues(c, m[1] ? { lang: m[1] } : null), path: pathOf(u) || '/' }); }))) : [];
    const blocks = (r, f) => { const rr = r.replace(/\*$/, ''); return rr.length > 1 && rr.startsWith('/') && ('/' + f + '/').startsWith(rr); }; // does this robots.txt rule cover the whole /xx folder?
    bundle.robots = S ? { blocked: Object.keys(S.folders).filter(f => S.robots.some(r => blocks(r, f))).map(f => '/' + f), legacy: S.robots.filter(r => /^\/[a-z]{2}-[a-z]{2}\/?$/.test(r)) } : null;
    /* personas from the library */
    let K = null, kerr = ''; try { K = await knowledge(); } catch (e) { kerr = errText(e); }
    const profL = profile(A, S, tkLabel), profG = codes ? profile(all, S, tkLabel) : profL;
    bundle.profile = { sources: profL.present, terms: profL.terms.size };
    if (K && ((K.segments || []).length || (K.industries || []).length) && profL.terms.size) {
      const PVv = personas(K), rows = PVv.list.map(P => { const a = score(profL, P, PVv.idf), g = codes ? score(profG, P, PVv.idf) : a; return { P, s: a.s, g: g.s, vec: a.vec }; }).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
      let known = 0, totW = 0; profL.terms.forEach((w, t) => { totW += w; if (PVv.idf.has(t)) known += w; });
      bundle.profile.matched = pct(known, totW);
      bundle.personas = rows.slice(0, 6).map((x, i) => {
        const P = x.P, o = P.o, lift = codes && x.g > 0 && conf !== 'thin' && conf !== 'none' ? x.s / x.g : null, items = profL.items.map(it => ({ it, sc: overlapJ(it.t, x.vec, P.v) * it.share })).filter(z => z.sc > 0).sort((a, b) => b.sc - a.sc);
        const pick = (k, n) => items.filter(z => z.it.k === k).slice(0, n).map(z => z.it);
        const why = [].concat(pick('search', 3).map(i => ({ kind: 'Search', text: '"' + i.label + '"', detail: N(i.impr) + ' impressions, ' + N(i.clicks) + ' clicks, position ' + r1(i.pos) })), pick('buyers', 2).map(i => ({ kind: 'Buyers', text: i.kind + ' "' + i.label + '"', detail: N(i.rev) + ' in sales' })), pick('site', 2).map(i => ({ kind: 'Pages read', text: i.label, detail: N(i.views) + ' views' })), pick('items', 1).map(i => ({ kind: 'Items sold', text: i.label, detail: N(i.rev) + ' in sales' })), pick('crm', 1).map(i => ({ kind: 'Enquiries', text: i.label, detail: N(i.n) + ' enquiries' })));
        const angles = o.angles.map(a => ({ a, sc: overlapW(toks(a), x.vec) })).sort((a, b) => b.sc - a.sc).slice(0, 3).map(z => z.a);
        const doubts = P.type === 'segment' ? o.doubts.map(d => ({ q: d.q, how: d.how, sc: overlapW(toks(d.q + ' ' + d.how), x.vec) })) : o.questions.map(d => ({ q: d.q, how: d.a, sc: overlapW(toks(d.q + ' ' + d.a), x.vec) }));
        const hold = P.type === 'segment' ? o.customer.slice(0, 40).map(c => ({ kind: c.kind, text: c.text, sc: overlapW(toks(c.text), x.vec) })).sort((a, b) => b.sc - a.sc).slice(0, 2) : (o.challenges || []).map(c => ({ kind: 'Challenge', text: c.title, sc: overlapW(toks(c.title + ' ' + c.why), x.vec) })).sort((a, b) => b.sc - a.sc).slice(0, 2);
        return { rank: i + 1, type: P.type, id: P.id, name: P.name, relevance: x.s, lift, over: lift != null && lift >= HEUR.liftHigh, under: lift != null && lift <= HEUR.liftLow, why, angles, doubts: doubts.sort((a, b) => b.sc - a.sc).slice(0, 2).map(d => ({ q: d.q, how: d.how })), holds: hold.map(h => ({ kind: h.kind, text: h.text })) };
      });
      const mx = bundle.personas[0] ? bundle.personas[0].relevance : 1; bundle.personas.forEach(p => { p.bar = pct(p.relevance, mx); });
    } else bundle.personas = [], bundle.personasNote = kerr ? 'The library could not be read (' + kerr + '). Personas and industry playbooks come from the library folders "Buyer personas and pain points" and "Industry playbooks".' : (!profL.terms.size ? 'There is no search, page, sales or enquiry evidence for this location in the chosen period, so no persona can be matched.' : 'The library holds no buyer persona or industry playbook documents yet.');
    /* what to do */
    bundle.actions = actions(bundle, S, A, conf);
    /* Google rank for the region (weekly scan in Competitor watch) */
    try { const cw = await competitors(); const want = codes ? new Set(codes.map(cc => CC[cc].group)) : null; bundle.serp = (cw.serp || []).filter(s => !want || [...want].some(g => (g === 'gcc' && /gcc/i.test(s.region)) || (g === 'india' && /india/i.test(s.region)) || (g === 'africa' && /africa/i.test(s.region)))).map(s => ({ region: s.region, query: s.query, at: s.at, tritorc: s.tritorcPos, rivals: (s.rivals || []).slice(0, 4) })); } catch { bundle.serp = []; }
    return bundle;
  }

  /* the plain list of things to do: library angles for the matched personas, placed in the recommended folder, plus website fixes the data shows */
  function actions(B, S, A, conf) {
    const out = [], lead = B.folders[0], prim = lead && lead.primary ? lead.primary : '';
    const top = B.topics || [];
    for (const p of (B.personas || []).slice(0, 3)) {
      const tk = top.slice(0, 5); const vecs = (PV.list.find(x => x.id === p.id) || {}).v || new Map();
      let t = tk.map(x => ({ x, o: overlapW([...(S && S.cats.get(x.slug) ? S.cats.get(x.slug).tok : [])], vecs) })).sort((a, b) => b.o - a.o || b.x.share - a.x.share)[0]; t = t && t.x;
      const ev = p.why.slice(0, 3).map(w => w.kind + ': ' + w.text + ' (' + w.detail + ')');
      out.push({ type: 'content', priority: 1 + p.rank, persona: p.name, personaKind: p.type, title: p.angles[0] || ('Content for ' + p.name), answer: p.doubts[0] || null, topic: t ? t.label : '', folder: prim, page: t && t.url ? { url: t.url, exists: !!t.inFolder, elsewhere: t.elsewhere || [], canonicalElsewhere: !!((B.checks || []).find(c => c.url === t.url && (c.issues || []).some(i => /^Canonical/.test(i)))) } : null, evidence: ev, also: p.angles.slice(1, 3) });
    }
    for (const f of B.folders.slice(0, 6)) {
      if (f.newFolder) out.push({ type: 'folder', priority: 10, title: 'Open ' + f.newFolder.suggest + ' for ' + f.name, body: f.newFolder.reason + ' Until then publish in ' + f.primary + '.', evidence: [] });
      for (const i of f.issues) out.push({ type: 'site', priority: 11, title: f.name + ': ' + (/land inside/.test(i) ? 'visitors are not reaching the folder' : 'language gap'), body: i, evidence: [] });
    }
    for (const t of top.slice(0, 5)) if (prim && t.inFolder === false) out.push({ type: 'site', priority: 12, title: t.label + ' has no page in ' + prim, body: 'It is a top product line here (' + r0(t.share * 100) + '% of demand' + (t.lift ? ', ' + r1(t.lift) + '× the all-market level' : '') + ')' + (t.elsewhere && t.elsewhere.length ? ' and the page exists in ' + t.elsewhere.join(', ') + '.' : ' and no folder has a page for it.'), evidence: [] });
    const gap = (B.queries || []).filter(x => x.flag === 'quick win').slice(0, 3); gap.forEach(x => out.push({ type: 'search', priority: 13, title: 'Push "' + x.q + '" onto page one', body: 'Position ' + x.pos + ' with ' + N(x.impr) + ' impressions in this location. A page or section written for this search is the fastest win.', evidence: [] }));
    const chk = (B.checks || []).filter(c => c.status > 0), byIssue = new Map(); chk.forEach(c => (c.issues || []).forEach(i => { (byIssue.get(i) || byIssue.set(i, []).get(i)).push(c.path); }));
    const rank = k => (/Canonical/.test(k) ? 0 : /noindex|not found/i.test(k) ? 0 : /hreflang/.test(k) ? 1 : 2);
    [...byIssue.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1].length - a[1].length).slice(0, 3).forEach(([k, ps]) => out.push({ type: 'site', priority: rank(k) === 0 ? 5 : 14, title: rank(k) === 0 ? 'Fix before publishing: ' + k.replace(/^Canonical link points/, 'canonical link points').replace(/, not to itself/, ' instead of itself') : 'Website fix: ' + k.split(':')[0], body: k + '. Found on ' + ps.length + ' of the ' + chk.length + ' pages checked just now (' + ps.slice(0, 3).join(', ') + (ps.length > 3 ? ' and more' : '') + (rank(k) === 0 && /Canonical/.test(k) ? '). A page whose canonical points elsewhere is folded into that page by search engines, so what you publish here will not rank in this country folder.' : ').'), evidence: [] }));
    if (conf === 'thin' || conf === 'none') out.unshift({ type: 'note', priority: 0, title: 'Thin data for this location', body: 'Fewer than ' + HEUR.minImpr + ' search impressions, ' + HEUR.minSessions + ' visits and ' + HEUR.minInvoices + ' invoices in the period. Treat the ranking as a hint, or choose a longer period.', evidence: [] });
    return out.sort((a, b) => a.priority - b.priority);
  }

  const okDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s));
  async function route(req, res, p, M) {
    if (p === '/geo/market' && M === 'GET') {
      const u = new URL(req.url, 'http://x'), q = Object.fromEntries(u.searchParams);
      if (!okDate(q.from) || !okDate(q.to) || q.from > q.to) return send(res, 400, { error: 'Choose a valid period.' }), true;
      if ((Date.parse(q.to) - Date.parse(q.from)) / DAY > 400) return send(res, 400, { error: 'The period can be at most 400 days.' }), true;
      if (q.pf && (!okDate(q.pf) || !okDate(q.pt))) { q.pf = ''; q.pt = ''; }
      try { return send(res, 200, await analyse(q)), true; } catch (e) { return send(res, 500, { error: errText(e) }), true; }
    }
    return false;
  }
  /* ---------- machine access: everything on the tab as one JSON document (GET /api/markets, key-protected in server.js) ---------- */
  const COMPACT = ['loc', 'period', 'sources', 'confidence', 'profile', 'kpis', 'personas', 'folders', 'actions', 'cachedAt'];
  const isoDay = t => new Date(t).toISOString().slice(0, 10);
  async function apiMarkets(q) {
    q = q || {};
    let from = q.from, to = q.to, pf = q.pf, pt = q.pt;
    if (!from && !to) {
      const days = Math.round(+q.days || 90); if (!(days >= 7 && days <= 400)) return { status: 400, body: { error: 'days must be between 7 and 400.' } };
      to = isoDay(Date.now() - DAY); from = isoDay(Date.parse(to) - (days - 1) * DAY);
    }
    if (!okDate(from) || !okDate(to) || from > to) return { status: 400, body: { error: 'Give both from and to as YYYY-MM-DD, or use days.' } };
    const len = Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1;
    if (len > 400) return { status: 400, body: { error: 'The period can be at most 400 days.' } };
    if (!pf || !pt || !okDate(pf) || !okDate(pt)) { pt = isoDay(Date.parse(from) - DAY); pf = isoDay(Date.parse(pt) - (len - 1) * DAY); }
    const base = { from, to, pf, pt }, compact = /^(1|true|yes)$/i.test(String(q.compact || '')), one = q.loc && String(q.loc).trim() !== '' && String(q.loc).toLowerCase() !== 'every';
    const trim = b => { const o = {}; for (const k of (compact ? COMPACT : Object.keys(b))) if (k in b && k !== 'locations' && k !== 'heur') o[k] = b[k]; return o; };
    try {
      const first = await analyse({ ...base, loc: one ? String(q.loc).trim() : 'ALL', fresh: /^(1|true|yes)$/i.test(String(q.fresh || '')) });
      const markets = {}, index = first.locations;
      markets[first.loc.code] = trim(first);
      if (!one) {
        const max = Math.min(80, Math.max(1, Math.round(+q.max || 60))), want = index.filter(l => l.code !== 'ALL').slice(0, 20 + max);
        const regions = want.filter(l => l.kind === 'region'), countries = want.filter(l => l.kind === 'country').slice(0, max), todo = regions.concat(countries);
        for (let i = 0; i < todo.length; i += 3) await Promise.all(todo.slice(i, i + 3).map(async l => { try { markets[l.code] = trim(await analyse({ ...base, loc: l.code })); } catch (e) { markets[l.code] = { error: errText(e) }; } }));
      }
      return { status: 200, body: { generatedAt: new Date().toISOString(), period: { from, to, pf, pt }, compact, count: Object.keys(markets).length, index, heur: first.heur, markets } };
    } catch (e) { return { status: 500, body: { error: errText(e) } }; }
  }

  return { route, analyse, apiMarkets, _t: { CACHE, FLY, load, warm, saveNow, keyOf, FRESH, RETRY, toks, slugToks, ccOfName, CC, BY3, merge, profile, personas, score, folderPlan, topics, pageIssues, folderOf, mk, HEUR } };
};
