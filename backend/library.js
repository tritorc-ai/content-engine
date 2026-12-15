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

