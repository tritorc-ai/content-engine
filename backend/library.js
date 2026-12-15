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
import * as THREE from 'three';import {OrbitControls} from 'three/addons/controls/OrbitControls.js';import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';import {STLLoader} from 'three/addons/loaders/STLLoader.js';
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
 else{obj=await new Promise((ok,no)=>new GLTFLoader().parse(buf,'',g=>ok(g.scene),no))}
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

