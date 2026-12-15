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

