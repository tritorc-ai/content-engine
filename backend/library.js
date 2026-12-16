'use strict';
/* Document library: files on this server's disk, records + extracted text in MongoDB Atlas.
   The connection string lives only in data/library-config.json (never sent to the browser). */
const fs = require('fs'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), cp = require('child_process');

const FOLDERS = [
  'Product catalogs', 'Datasheets and flyers', 'Industry leaflets', 'Company and capability', 'Industry playbooks',
  'Application guides', 'Buyer personas and pain points', 'Competitors', 'Brand assets', '3D and tools', 'Videos'
];
const INLINE = new Set(['.pdf', '.png', '.webp', '.jpg', '.jpeg', '.txt', '.html', '.mp4', '.webm', '.mov', '.m4v']); /* files the browser can show itself */
const STORE_ONLY = new Set(['Brand assets', '3D and tools', 'Videos']); /* stored for download, not read by the engine */
const KIND_BY_FOLDER = { 'Product catalogs': 'own catalog', 'Datasheets and flyers': 'datasheet', 'Industry leaflets': 'own catalog', 'Company and capability': 'other', 'Industry playbooks': 'other', 'Application guides': 'other', 'Buyer personas and pain points': 'other', 'Competitors': 'other', 'Brand assets': 'other', '3D and tools': 'other', 'Videos': 'other' };
const TOPICS = {
  'torque-wrench': /torque\s*wrench|torqu(e|ing)\s*(tool|power|pack)|reaction\s*arm|square\s*drive|hydraulic\s*torque/i,
  'bolt-tensioner': /bolt\s*tension|stud\s*tension|tensioner/i,
  'tube-expander': /tube\s*(expand|tool|clean|extract)|retubing|heat\s*exchanger/i,
  'line-boring': /line\s*bor|on[\s-]*site\s*machin|in[\s-]*situ\s*machin|flange\s*facing|milling/i,
  'flange': /flange\s*(manage|face|alignment|spread|checklist|tighten)|zero[\s-]*leak|joint\s*integrity/i,
  'hot-tap': /hot\s*tap|line\s*stopp|line\s*stop|tapping\s*machine/i,
  'calibration': /calibrat/i,
  'pipe-cutting': /pipe\s*(cut|bevel)|bevelling|cold\s*cut|casing\s*cutter/i,
  'bolt-heating': /bolt\s*heat|induction\s*heat/i,
  'wind-bolting': /wind\s*(turbine|power|tower)|tower\s*flange/i
};


const VIEWER = `<!doctype html><html><head><meta charset="utf-8"><title>3D viewer</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;height:100%;background:#eef1f5;font:14px system-ui,Segoe UI,Arial,sans-serif;color:#1f2937;overflow:hidden}
#bar{position:fixed;top:0;left:0;right:0;display:flex;gap:10px;align-items:center;padding:10px 14px;background:rgba(255,255,255,.92);border-bottom:1px solid #d6dbe3;z-index:2}
#bar b{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}button,a.b{font:inherit;padding:6px 12px;border:1px solid #c5ccd6;background:#fff;border-radius:6px;cursor:pointer;color:#1f2937;text-decoration:none}
#msg{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#5f6675;z-index:1;text-align:center;padding:20px}
#hint{position:fixed;bottom:10px;left:14px;color:#5f6675;font-size:12px;z-index:2}canvas{display:block}</style></head><body>
<div id="bar"><b id="t">Loading...</b><button id="wf">Wireframe</button><button id="rs">Reset view</button><a class="b" id="dl" href="#">Download</a></div>
<div id="msg">Loading the model...</div><div id="hint">Drag to rotate · scroll to zoom · right-drag to move</div>
<script type="importmap">{"imports":{"three":"https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js","three/addons/":"https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three';import {OrbitControls} from 'three/addons/controls/OrbitControls.js';import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';import {DRACOLoader} from 'three/addons/loaders/DRACOLoader.js';import {STLLoader} from 'three/addons/loaders/STLLoader.js';
const q=new URLSearchParams(location.search),id=q.get('id'),msg=document.getElementById('msg'),fail=m=>{msg.style.display='flex';msg.textContent=m};
document.getElementById('dl').href='/library/file/'+id;
try{
 const meta=await fetch('/library/docs/'+id+'/info').then(r=>r.ok?r.json():Promise.reject(new Error('This model was not found.')));
 document.getElementById('t').textContent=meta.name;document.title=meta.name;
 const sc=new THREE.Scene();sc.background=new THREE.Color(0xeef1f5);
 const cam=new THREE.PerspectiveCamera(45,innerWidth/innerHeight,.01,1e6),ren=new THREE.WebGLRenderer({antialias:true});ren.setPixelRatio(devicePixelRatio);ren.setSize(innerWidth,innerHeight);document.body.appendChild(ren.domElement);
 sc.add(new THREE.HemisphereLight(0xffffff,0x8a8f98,1.1));const dl=new THREE.DirectionalLight(0xffffff,1.6);dl.position.set(3,5,4);sc.add(dl);const dl2=new THREE.DirectionalLight(0xffffff,.7);dl2.position.set(-4,2,-3);sc.add(dl2);
 const ctl=new OrbitControls(cam,ren.domElement);ctl.enableDamping=true;
 const buf=await fetch('/library/file/'+id).then(r=>r.ok?r.arrayBuffer():Promise.reject(new Error('The file is not on this server yet.')));
 let obj;
 if(meta.ext==='.stl'){const g=new STLLoader().parse(buf);g.computeVertexNormals();obj=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:0x7d8fa6,metalness:.35,roughness:.5}));obj.rotation.x=-Math.PI/2}
 else{const gl=new GLTFLoader();gl.setMeshoptDecoder(MeshoptDecoder);const dr=new DRACOLoader();dr.setDecoderPath('https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/libs/draco/gltf/');gl.setDRACOLoader(dr);obj=await new Promise((ok,no)=>gl.parse(buf,'',g=>ok(g.scene),no))}
 sc.add(obj);
 const fit=()=>{const b=new THREE.Box3().setFromObject(obj),s=b.getSize(new THREE.Vector3()),c=b.getCenter(new THREE.Vector3()),m=Math.max(s.x,s.y,s.z)||1;ctl.target.copy(c);cam.position.set(c.x+m*1.2,c.y+m*.8,c.z+m*1.6);cam.near=m/1000;cam.far=m*100;cam.updateProjectionMatrix();ctl.update()};fit();
 document.getElementById('rs').onclick=fit;let wf=false;document.getElementById('wf').onclick=()=>{wf=!wf;obj.traverse(o=>{if(o.isMesh){(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>m.wireframe=wf)}})};
 addEventListener('resize',()=>{cam.aspect=innerWidth/innerHeight;cam.updateProjectionMatrix();ren.setSize(innerWidth,innerHeight)});
 msg.style.display='none';(function loop(){requestAnimationFrame(loop);ctl.update();ren.render(sc,cam)})();
}catch(e){fail(e.message||'Could not open this model.')}
</script></body></html>`;

module.exports = function (ctx) {
  const { DATA, send } = ctx;
  const CFG_FILE = path.join(DATA, 'library-config.json'), FILES = path.join(DATA, 'library-files');
  const MAXUP = 2048 * 1024 * 1024, MAXTEXT = 600000;
  let C = {}; try { C = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')); } catch { }
  const saveC = () => fs.writeFileSync(CFG_FILE, JSON.stringify(C, null, 2), { mode: 0o600 });
  let client = null, coll = null, cache = [], cacheAt = 0, lastErr = '';

  async function col() {
    if (coll) return coll;
    if (!C.mongoUri) throw new Error('The library database is not connected yet. Paste the MongoDB Atlas connection string in the Library tab.');
    let MC; try { MC = require('mongodb').MongoClient; } catch { throw new Error('The MongoDB driver is not installed on this server (run: npm install mongodb in the app folder).'); }
    client = new MC(C.mongoUri, { serverSelectionTimeoutMS: 12000, maxPoolSize: 4 });
    let ce; for (let k = 0; k < 4; k++) { try { await client.connect(); ce = null; break; } catch (e) { ce = e; await new Promise(o => setTimeout(o, 1500)); } }
    if (ce) { const e = ce; client = null; throw new Error('Could not reach MongoDB Atlas: ' + String(e.message).replace(/\/\/[^@\s]*@/g, '//***@').slice(0, 200) + ' (check the Atlas network access list)'); }
    coll = client.db(C.db || 'content_engine').collection('library_docs');
    try { await coll.createIndex({ text: 'text', name: 'text' }, { name: 'lib_text', default_language: 'none' }); await coll.createIndex({ folder: 1, added: -1 }); await coll.createIndex({ sha: 1 }, { name: 'lib_sha' }); } catch { }
    return coll;
  }

  /* ---------- text extraction ---------- */
  let PDFTT; const pdftotext = () => {
    if (PDFTT !== undefined) return PDFTT;
    for (const c of [C.pdftotext, 'pdftotext', '/usr/bin/pdftotext']) {
      if (!c) continue; try { if (cp.spawnSync(c, ['-v'], { timeout: 5000 }).error == null) return (PDFTT = c); } catch { }
    }
    return (PDFTT = '');
  };
  function zipEntries(buf) {
    let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
    if (e < 0) return [];
    const n = buf.readUInt16LE(e + 10); let o = buf.readUInt32LE(e + 16); const out = [];
    for (let i = 0; i < n; i++) {
      if (buf.readUInt32LE(o) !== 0x02014b50) break;
      const m = buf.readUInt16LE(o + 10), cs = buf.readUInt32LE(o + 20), nl = buf.readUInt16LE(o + 28), xl = buf.readUInt16LE(o + 30), cl = buf.readUInt16LE(o + 32), lo = buf.readUInt32LE(o + 42);
      out.push({ name: buf.toString('utf8', o + 46, o + 46 + nl), method: m, csize: cs, off: lo }); o += 46 + nl + xl + cl;
    }
    return out;
  }
  function zipRead(buf, en) {
    const nl = buf.readUInt16LE(en.off + 26), xl = buf.readUInt16LE(en.off + 28), s = en.off + 30 + nl + xl, raw = buf.subarray(s, s + en.csize);
    return en.method === 8 ? zlib.inflateRawSync(raw) : raw;
  }
  const xmlText = x => x.replace(/<\/(w:p|row|si)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/[ \t]+/g, ' ');
  function extract(file, ext) {
    ext = ext.toLowerCase();
    try {
      if (ext === '.pdf') {
        const t = pdftotext(); if (!t) return { text: '', pages: 0, note: 'no PDF reader on this server' };
        const r = cp.spawnSync(t, ['-layout', '-enc', 'UTF-8', file, '-'], { maxBuffer: 256 * 1024 * 1024, timeout: 120000 });
        const s = String(r.stdout || ''); return { text: s.replace(/\f/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim(), pages: (s.match(/\f/g) || []).length || (s.trim() ? 1 : 0) };
      }
      if (ext === '.txt' || ext === '.md' || ext === '.csv' || ext === '.html') return { text: fs.readFileSync(file, 'utf8').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim(), pages: 0 };
      if (ext === '.xlsx' || ext === '.docx') {
        const b = fs.readFileSync(file), es = zipEntries(b), want = ext === '.xlsx' ? es.filter(x => /(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(x.name)) : es.filter(x => /word\/document\.xml$/.test(x.name));
        return { text: want.map(x => xmlText(zipRead(b, x).toString('utf8').replace(/<\/c>/g, ' | '))).join('\n').trim(), pages: 0 };
      }
    } catch (e) { return { text: '', pages: 0, note: String(e.message).slice(0, 100) }; }
    return { text: '', pages: 0 };
  }
  function topicsOf(text) {
    const t = String(text || '').slice(0, MAXTEXT), out = [];
    for (const [k, re] of Object.entries(TOPICS)) { const m = t.match(new RegExp(re.source, 'gi')); if (m && m.length >= 2) out.push(k); }
    return out;
  }

  const escH = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const unx = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
  function xlsxHtml(buf, title) {
    const es = zipEntries(buf), get = re => es.filter(x => re.test(x.name)), rd = x => zipRead(buf, x).toString('utf8');
    const ss = []; for (const x of get(/sharedStrings\.xml$/)) for (const m of rd(x).matchAll(/<si>([\s\S]*?)<\/si>/g)) ss.push(unx([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')));
    const names = []; for (const x of get(/xl\/workbook\.xml$/)) for (const m of rd(x).matchAll(/<sheet\b[^>]*name="([^"]*)"/g)) names.push(unx(m[1]));
    const sheets = get(/worksheets\/sheet\d+\.xml$/).sort((a, b) => parseInt(a.name.match(/(\d+)\.xml/)[1]) - parseInt(b.name.match(/(\d+)\.xml/)[1]));
    const col = r => { let n = 0; for (const ch of r.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    let out = '';
    sheets.forEach((x, si) => {
      const rows = []; let mx = 0;
      for (const rm of rd(x).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) { const cells = []; for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) { const at = cm[1], ref = (/r="([A-Z]+\d+)"/.exec(at) || [])[1], t = (/t="(\w+)"/.exec(at) || [])[1], body = cm[2] || ''; let v = ''; if (t === 's') v = ss[parseInt((/<v>(\d+)<\/v>/.exec(body) || [])[1], 10)] || ''; else if (t === 'inlineStr') v = unx([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(q => q[1]).join('')); else v = unx((/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1] || ''); if (ref) { cells[col(ref)] = v; mx = Math.max(mx, col(ref) + 1); } } rows.push(cells); if (rows.length >= 3000) break; }
      out += '<h2>' + escH(names[si] || 'Sheet ' + (si + 1)) + '</h2><div class="w"><table>' + rows.filter(r => r.some(v => v)).map((r, i) => '<tr>' + Array.from({ length: mx }, (_, k) => (i === 0 ? '<th>' : '<td>') + escH(r[k] || '') + (i === 0 ? '</th>' : '</td>')).join('') + '</tr>').join('') + '</table></div>';
    });
    return '<!doctype html><html><head><meta charset="utf-8"><title>' + escH(title) + '</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:14px system-ui,Segoe UI,Arial,sans-serif;margin:0;padding:18px 22px;color:#1f2937;background:#f6f7f9}h1{font-size:18px;margin:0 0 4px}h2{font-size:15px;margin:22px 0 8px}.w{overflow:auto;background:#fff;border:1px solid #d6dbe3;border-radius:8px}table{border-collapse:collapse;min-width:100%}th,td{border-bottom:1px solid #e5e8ee;padding:6px 10px;text-align:left;vertical-align:top;max-width:420px}th{background:#eef1f5;position:sticky;top:0}p{color:#5f6675;margin:0}</style></head><body><h1>' + escH(title) + '</h1><p>Read-only preview. Use Download in the Library for the original file.</p>' + out + '</body></html>';
  }
  /* ---------- records ---------- */
  const pub = d => ({ id: d._id, name: d.name, folder: d.folder, kind: d.kind, owner: d.owner, pages: d.pages || 0, size: d.size || 0, added: d.added, tks: d.tks || '', status: d.status, ext: d.ext, hasFile: fs.existsSync(path.join(FILES, d._id + (d.ext || ''))), note: d.note || '' });
  async function refresh() { const c = await col(); cache = (await c.find({}, { projection: { text: 0 } }).sort({ added: -1 }).toArray()); cacheAt = Date.now(); return cache; }

  const sha256 = f => new Promise((ok, no) => { const h = crypto.createHash('sha256'); fs.createReadStream(f).on('data', x => h.update(x)).on('end', () => ok(h.digest('hex'))).on('error', no); });
  /* give every record without a fingerprint one, so older files take part in duplicate checks */
  async function backfill() {
    const c = await col(); let n = 0;
    for (const d of await c.find({ sha: { $exists: false } }, { projection: { ext: 1 } }).toArray()) { const f = path.join(FILES, d._id + (d.ext || '')); if (!fs.existsSync(f)) continue; try { await c.updateOne({ _id: d._id }, { $set: { sha: await sha256(f) } }); n++; } catch { } }
    return n;
  }
  /* store a file already on disk (used by upload and by the bulk import script) */
  async function addFile(src, o) {
    const c = await col(), ext = (path.extname(o.name || src) || '').toLowerCase(), id = o.id || crypto.randomBytes(6).toString('hex');
    const sha = await sha256(src);
    if (!o.allowDup) { const dup = await c.findOne({ sha }, { projection: { name: 1, folder: 1 } }); if (dup) return { duplicate: true, of: { id: dup._id, name: dup.name, folder: dup.folder } }; }
    fs.mkdirSync(FILES, { recursive: true }); const dst = path.join(FILES, id + ext);
    if (path.resolve(src) !== path.resolve(dst)) fs.copyFileSync(src, dst);
    const folder = FOLDERS.includes(o.folder) ? o.folder : 'Product catalogs', so = o.index ? false : (STORE_ONLY.has(folder) || o.storeOnly);
    const x = so ? { text: '', pages: 0 } : extract(dst, ext), text = x.text.slice(0, MAXTEXT);
    const rec = { _id: id, name: String(o.name || path.basename(src)).slice(0, 200), folder, kind: o.kind || KIND_BY_FOLDER[folder] || 'other', owner: o.owner || 'Tritorc', ext, size: fs.statSync(dst).size, pages: x.pages || 0, added: o.added || new Date().toISOString().slice(0, 10), sha, tks: so ? '' : topicsOf(text).join(','), status: so ? 'stored' : (text ? 'indexed' : 'pending'), text, note: o.note || x.note || '' };
    await c.insertOne(rec); cache = []; cacheAt = 0; corp = null; return pub(rec);
  }

  /* ---------- routes ---------- */
  const readRaw = (req, max) => new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', d => { n += d.length; if (n > max) { no(new Error('File is larger than ' + Math.round(max / 1048576) + ' MB.')); req.destroy(); } else ch.push(d); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', no); });
  async function route(req, res, p, M, U) {
    let m0; const admin = U && U.role === 'admin', fail = (code, msg) => (send(res, code, { error: msg }), true);
    try {
      if (p === '/library/config' && M === 'GET') {
        let docs = null, err = ''; if (C.mongoUri) { try { docs = (await col().then(c => c.countDocuments())); } catch (e) { err = e.message; } }
        return send(res, 200, { folders: FOLDERS, storeOnly: [...STORE_ONLY], hasUri: !!C.mongoUri, connected: docs != null, docs, error: err, pdfReader: !!pdftotext() }), true;
      }
      if (p === '/library/config' && M === 'PUT') {
        if (!admin) return fail(403, 'Admin only.');
        let b = ''; await new Promise(ok => { req.on('data', d => b += d); req.on('end', ok); }); b = JSON.parse(b || '{}');
        const uri = String(b.mongoUri || '').trim(); if (!/^mongodb(\+srv)?:\/\//.test(uri)) return fail(400, 'That is not a MongoDB connection string (it starts with mongodb+srv://).');
        const old = { u: C.mongoUri, c: coll, cl: client }; C.mongoUri = uri; coll = null; client = null;
        try { await col(); } catch (e) { C.mongoUri = old.u; coll = old.c; client = old.cl; return fail(400, e.message); }
        saveC(); return send(res, 200, { ok: true }), true;
      }
      if (p === '/library/preview' && M === 'GET') {
        const id = new URL(req.url, 'http://x').searchParams.get('id') || '', c = await col(), dd = await c.findOne({ _id: id }, { projection: { text: 0 } });
        if (!dd || dd.ext !== '.xlsx') return fail(404, 'No such spreadsheet.');
        const f = path.join(FILES, dd._id + dd.ext); if (!fs.existsSync(f)) return fail(404, 'The file itself is not on this server yet.');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(xlsxHtml(fs.readFileSync(f), dd.name)); return true;
      }
      if (p === '/library/check' && M === 'GET') {
        const q = new URL(req.url, 'http://x').searchParams, nm = String(q.get('name') || ''), sz = parseInt(q.get('size') || '0', 10), c = await col();
        const sh = String(q.get('sha') || '').toLowerCase(); if (/^[0-9a-f]{64}$/.test(sh)) { const hs = await c.findOne({ sha: sh }, { projection: { name: 1, folder: 1 } }); if (hs) return send(res, 200, { match: { id: hs._id, name: hs.name, folder: hs.folder }, by: 'content' }), true; }
        const hits = sz ? await c.find({ size: sz }, { projection: { name: 1, folder: 1 } }).toArray() : [], hit = hits.find(h => h.name === nm || h.name.endsWith('/' + nm));
        return send(res, 200, { match: hit ? { id: hit._id, name: hit.name, folder: hit.folder } : null }), true;
      }
      if (p === '/library/viewer' && M === 'GET') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(VIEWER); return true; }
      if ((m0 = p.match(/^\/library\/docs\/(\w+)\/info$/)) && M === 'GET') { const c = await col(), d = await c.findOne({ _id: m0[1] }, { projection: { name: 1, ext: 1 } }); return d ? (send(res, 200, { name: d.name, ext: d.ext }), true) : fail(404, 'No such document.'); }
      if (p === '/library/docs' && M === 'GET') {
        const q = new URL(req.url, 'http://x').searchParams, folder = q.get('folder') || '', s = (q.get('q') || '').trim();
        const c = await col();
        if (s) {
          const re = new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), rows = await c.find({ $or: [{ name: re }, { text: re }], ...(folder ? { folder } : {}) }, { projection: { text: 1, name: 1, folder: 1, kind: 1, owner: 1, pages: 1, size: 1, added: 1, tks: 1, status: 1, ext: 1 } }).limit(60).toArray();
          return send(res, 200, rows.map(d => { const i = d.text ? d.text.search(re) : -1; return Object.assign(pub(d), { snippet: i >= 0 ? d.text.slice(Math.max(0, i - 80), i + 160).replace(/\s+/g, ' ') : '' }); })), true;
        }
        if (!cache.length || Date.now() - cacheAt > 30000) await refresh();
        return send(res, 200, cache.filter(d => !folder || d.folder === folder).map(pub)), true;
      }
      let m;
      if ((m = p.match(/^\/library\/file\/(\w+)$/)) && M === 'GET') {
        const c = await col(), d = await c.findOne({ _id: m[1] }, { projection: { text: 0 } }); if (!d) return fail(404, 'No such document.');
        const f = path.join(FILES, d._id + (d.ext || '')); if (!fs.existsSync(f)) return fail(404, 'The file itself is not on this server yet (only its record is).');
        if (d.ext === '.xlsx' && new URL(req.url, 'http://x').searchParams.get('view')) { res.writeHead(302, { Location: '/library/preview?id=' + d._id }); res.end(); return true; } // Excel opens in the previewer, not as a download
        const mime = { '.pdf': 'application/pdf', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.html': 'text/html; charset=utf-8', '.zip': 'application/zip', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.txt': 'text/plain; charset=utf-8', '.glb': 'model/gltf-binary', '.stl': 'model/stl', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' }[d.ext] || 'application/octet-stream';
        const size = fs.statSync(f).size, rg = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''); let s0 = 0, e0 = size - 1, code = 200;
        if (rg && (rg[1] || rg[2])) { if (rg[1] === '') s0 = Math.max(0, size - parseInt(rg[2], 10)); else { s0 = parseInt(rg[1], 10); if (rg[2]) e0 = Math.min(size - 1, parseInt(rg[2], 10)); } if (s0 > e0 || s0 >= size) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); res.end(); return true; } code = 206; }
        res.writeHead(code, { 'Content-Type': mime, 'Content-Length': e0 - s0 + 1, 'Accept-Ranges': 'bytes', ...(code === 206 ? { 'Content-Range': 'bytes ' + s0 + '-' + e0 + '/' + size } : {}), 'Content-Disposition': (new URL(req.url, 'http://x').searchParams.get('view') && INLINE.has(d.ext) ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(d.name.endsWith(d.ext) ? d.name : d.name + d.ext), 'X-Content-Type-Options': 'nosniff', ...(d.ext === '.html' ? { 'Content-Security-Policy': 'sandbox allow-scripts allow-popups allow-modals' } : {}) });
        fs.createReadStream(f, { start: s0, end: e0 }).pipe(res); return true;
      }
      if (p === '/library/upload' && M === 'POST') {
        if (!admin) return fail(403, 'Admin only.');
        const q = new URL(req.url, 'http://x').searchParams, name = (q.get('name') || 'document').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 180);
        const tmp = path.join(FILES, '.upload-' + crypto.randomBytes(4).toString('hex')); fs.mkdirSync(FILES, { recursive: true });
        let n = 0, over = false; const ws = fs.createWriteStream(tmp);
        try {
          await new Promise((ok, no) => { req.on('data', ch => { n += ch.length; if (n > MAXUP && !over) { over = true; req.unpipe(ws); ws.destroy(); } }); req.on('end', () => over ? no(new Error('File is larger than ' + Math.round(MAXUP / 1073741824) + ' GB.')) : ws.end()); req.on('error', no); ws.on('error', no); ws.on('finish', ok); req.pipe(ws); });
          if (!n) return fail(400, 'The file was empty.');
          const r = await addFile(tmp, { name, folder: q.get('folder') || 'Product catalogs', owner: q.get('owner') || 'Tritorc', kind: q.get('kind') || '' }); return send(res, 200, r), true;
        } finally { try { fs.unlinkSync(tmp); } catch { } }
      }
      if ((m = p.match(/^\/library\/docs\/(\w+)$/))) {
        if (!admin) return fail(403, 'Admin only.');
        const c = await col();
        if (M === 'DELETE') { const d = await c.findOneAndDelete({ _id: m[1] }); if (d && d.ext != null) try { fs.unlinkSync(path.join(FILES, d._id + d.ext)); } catch { } cache = []; corp = null; return send(res, 200, { ok: true }), true; }
        if (M === 'PUT') {
          let b = ''; await new Promise(ok => { req.on('data', d => b += d); req.on('end', ok); }); b = JSON.parse(b || '{}'); const set = {};
          if (b.folder && FOLDERS.includes(b.folder)) set.folder = b.folder; if (b.name) set.name = String(b.name).slice(0, 200); if (b.owner) set.owner = String(b.owner).slice(0, 80); if (b.kind) set.kind = String(b.kind).slice(0, 40);
          if (Object.keys(set).length) await c.updateOne({ _id: m[1] }, { $set: set }); cache = []; return send(res, 200, { ok: true }), true;
        }
      }
    } catch (e) { return fail(500, String(e.message || e).slice(0, 300)); }
    return false;
  }
  /* documents in the shape the engine's own Documents table and gap checks already use */
  const engineDocs = () => cache.filter(d => d.status === 'indexed' && !STORE_ONLY.has(d.folder)).map(d => ({ id: 'lib-' + d._id, name: d.name, kind: d.kind, owner: d.owner, pages: d.pages || 0, added: d.added, tks: d.tks || '', status: 'indexed', note: d.folder }));
  setTimeout(() => { if (C.mongoUri) backfill().then(n => n && console.log('library: fingerprinted ' + n + ' files')).catch(() => { }); }, 25000);
  /* every indexed document with its text, kept for five minutes (used by the recommendations) */
  let corp = null, corpAt = 0;
  async function corpus() { if (corp && Date.now() - corpAt < 300000) return corp; const c = await col(); corp = await c.find({ status: 'indexed' }).toArray(); corpAt = Date.now(); return corp; }
  return { backfill, route, refresh, engineDocs, addFile, extract, zipEntries, zipRead, col, FOLDERS, TOPICS, corpus, fileExists: d => fs.existsSync(path.join(FILES, d._id + (d.ext || ''))), filePath: d => path.join(FILES, d._id + (d.ext || '')), records: async () => (cache && Date.now() - cacheAt < 300000) ? cache : refresh(), dropCorpus: () => { corp = null; }, ready: () => !!C.mongoUri };
};
