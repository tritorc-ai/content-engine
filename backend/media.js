'use strict';
/* Finds pictures that already exist in the library and offers them for a draft:
   - photos embedded in product catalogs, datasheets and leaflets (pulled out of the PDFs on demand)
   - the Tritorc logo and certification badges from "Brand assets"
   - the service animation videos from "Videos"
   Nothing is copied or stored: files are read from the library folder when asked for. */
const fs = require('fs');
const { extract } = require('./pdfimg.js');

const PHOTO_FOLDERS = new Set(['Product catalogs', 'Datasheets and flyers', 'Industry leaflets', 'Company and capability']);
const STOP = new Set('the and for with from that this are our your into over under after before when what how why who tritorc final updated new new 2023 2024 2025 2026 cata catalogue catalog pdf a an of in on at to by or as is it'.split(' '));
const words = t => String(t || '').toLowerCase().replace(/&/g, ' and ').split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w));
const stem = w => w.replace(/(ing|ers|er|es|s)$/, '');
const GENERIC = new Set('test tests testing tester service services operation operations barrier weld'.split(' '));
const BADGE = [['atex', 'ATEX'], ['ce logo', 'CE'], ['iso', 'ISO 9001'], ['ecitb', 'ECITB']];

module.exports = function (ctx) {
  const { LIB } = ctx;
  let IDX = null, IDXAt = 0, building = null; const LAST = new Map();

  async function build() {
    const recs = await LIB.records(), docs = [];
    for (const d of recs) {
      if (!PHOTO_FOLDERS.has(d.folder) || (d.ext || '').toLowerCase() !== '.pdf') continue;
      const f = LIB.filePath(d); if (!fs.existsSync(f)) continue;
      let list; try { list = extract(fs.readFileSync(f)); } catch (e) { continue; }
      if (!list.length) continue;
      /* keep the strongest pictures: cut-outs first, then the biggest */
      list.sort((a, b) => (b.mask ? 1 : 0) - (a.mask ? 1 : 0) || b.w * b.h - a.w * a.h);
      docs.push({ docId: d._id, name: d.name.replace(/\.pdf$/i, ''), folder: d.folder, tks: String(d.tks || '').split(',').map(x => x.trim()).filter(Boolean), pics: list.slice(0, 14).map(x => ({ n: x.n, w: x.w, h: x.h, masked: !!x.mask })), total: list.length });
    }
    const brand = recs.filter(d => d.folder === 'Brand assets' && /\.(png|jpe?g|webp)$/i.test(d.ext || '') && fs.existsSync(LIB.filePath(d)));
    const logo = brand.find(d => /new logo/i.test(d.name)) || null;
    const badges = BADGE.map(([k, label]) => { const d = brand.find(b => b.name.toLowerCase().includes(k)); return d ? { docId: d._id, label } : null; }).filter(Boolean);
    const videos = recs.filter(d => d.folder === 'Videos' && /\.(mp4|mov|webm|m4v)$/i.test(d.ext || '') && fs.existsSync(LIB.filePath(d))).map(d => ({ docId: d._id, name: d.name.replace(/\.[a-z0-9]+$/i, ''), w: new Set(words(d.name).filter(w => !GENERIC.has(w)).map(stem)) }));
    IDX = { docs, logo: logo && { docId: logo._id, name: logo.name }, badges, videos }; IDXAt = Date.now(); return IDX;
  }
  async function index() { if (IDX && Date.now() - IDXAt < 30 * 60e3) return IDX; if (!building) building = build().finally(() => { building = null; }); return building; }

  /* which documents and pictures suit a recommendation card */
  async function forCard(card, texts) {
    const I = await index(), cw = new Set(words([card.angle, card.tkLabel, ...(card.industries || []), ...texts].join(' ')).map(stem));
    const inds = (card.industries || []).join(' ').toLowerCase();
    const scored = I.docs.map(d => {
      let s = d.tks.includes(card.tk) ? 3 : 0; const dw = words(d.name).map(stem); for (const w of dw) if (cw.has(w)) s += 1;
      if (d.folder === 'Industry leaflets' && ((/oil|gas|petro|refin/.test(inds) && /oil|gas/i.test(d.name)) || (/wind/.test(inds) && /wind/i.test(d.name)) || (/min/.test(inds) && /min/i.test(d.name)))) s += 3;
      if (d.folder === 'Company and capability') s = Math.min(s, 1);
      return { d, s };
    }).filter(x => x.s > 0).sort((a, b) => b.s - a.s || b.d.pics.length - a.d.pics.length).slice(0, 3);
    const photos = []; for (let k = 0; photos.length < 12 && k < 6; k++) for (const { d } of scored) { const p = d.pics[k]; if (p && photos.length < 12) photos.push({ docId: d.docId, doc: d.name, n: p.n, w: p.w, h: p.h, masked: p.masked }); }
    const tw = new Set(words([card.angle, card.tkLabel].join(' ')).filter(w => !GENERIC.has(w)).map(stem));
    let vids = I.videos.map(v => { let s = 0; for (const w of v.w) if (tw.has(w)) s += 1; if (card.tk === 'hot-tap' && /hot|tapping|stopple/i.test(v.name)) s += 2; return { v, s }; }).filter(x => x.s >= 2 && !/around the world|in africa|kazakhstan|middle east/i.test(x.v.name)).sort((a, b) => b.s - a.s).slice(0, 3);
    return { photos, videos: vids.map(x => ({ docId: x.v.docId, name: x.v.name })), logo: I.logo, badges: I.badges };
  }

  /* serve one picture (or its transparency mask) */
  async function serve(res, send, docId, n, wantMask) {
    const I = await index(), doc = I.docs.find(d => d.docId === docId); if (!doc || !doc.pics.some(p => p.n === n)) return send(res, 404, { error: 'Not found' });
    const rec = (await LIB.records()).find(d => d._id === docId); if (!rec) return send(res, 404, { error: 'Not found' });
    let list = LAST.get(docId); if (!list) { list = extract(fs.readFileSync(LIB.filePath(rec))); LAST.set(docId, list); if (LAST.size > 4) LAST.delete(LAST.keys().next().value); }
    const it = list.find(x => x.n === n); if (!it || (wantMask && !it.mask)) return send(res, 404, { error: 'Not found' });
    const body = wantMask ? it.mask.data : it.data, type = wantMask || it.ext === '.png' ? 'image/png' : 'image/jpeg';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': body.length, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' }); res.end(body); return true;
  }
  return { index, forCard, serve };
};
