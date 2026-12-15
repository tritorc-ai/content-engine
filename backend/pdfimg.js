'use strict';
/* Pulls embedded photos out of a PDF without any external tool.
   Handles JPEG (DCTDecode) streams as they are, and 8-bit RGB / grey Flate images by re-encoding them as PNG.
   Anything else (CMYK, masks, JPX, tiny icons) is skipped. */
const zlib = require('zlib');

const crcT = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = b => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = crcT[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); }
function png(w, h, ch, raw) { /* raw: w*h*ch bytes, ch 1 or 3 */
  const rows = Buffer.alloc((w * ch + 1) * h); for (let y = 0; y < h; y++) { rows[y * (w * ch + 1)] = 0; raw.copy(rows, y * (w * ch + 1) + 1, y * w * ch, (y + 1) * w * ch); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ch === 1 ? 0 : 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
function unpredict(buf, w, ch, pred) { /* PNG predictors (10-15) */
  const stride = w * ch + 1, h = Math.floor(buf.length / stride), out = Buffer.alloc(h * w * ch);
  for (let y = 0; y < h; y++) {
    const f = buf[y * stride], src = y * stride + 1, dst = y * w * ch;
    for (let x = 0; x < w * ch; x++) {
      const a = x >= ch ? out[dst + x - ch] : 0, b = y ? out[dst - w * ch + x] : 0, c = x >= ch && y ? out[dst - w * ch + x - ch] : 0; let v = buf[src + x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[dst + x] = v & 255;
    }
  }
  return out;
}
const num = (d, k) => { const m = d.match(new RegExp('/' + k + '\\s+(\\d+)(?!\\s+\\d+\\s+R)')); return m ? +m[1] : 0; };

/* Returns photos found in a PDF: { n, w, h, ext, data, mask: {w,h,data(png)} | null, bpp }.
   opts: { minW, minH, maxCount, maxPixels, stat } */
function extract(buf, opts = {}) {
  const minW = opts.minW || 300, minH = opts.minH || 200, maxCount = opts.maxCount || 80, maxPx = opts.maxPixels || 6e6, stat = opts.stat || {}, out = [], seen = new Set();
  const bump = k => { stat[k] = (stat[k] || 0) + 1; };
  const s = buf.toString('latin1'), masks = new Set(), objAt = new Map();
  for (const m of s.matchAll(/\/SMask\s+(\d+)\s+\d+\s+R/g)) masks.add(+m[1]);
  for (const m of s.matchAll(/\/Mask\s+(\d+)\s+\d+\s+R/g)) masks.add(+m[1]);
  for (const m of s.matchAll(/(?:^|[\r\n\s])(\d+)\s+0\s+obj/g)) if (!objAt.has(+m[1])) objAt.set(+m[1], m.index + m[0].length);
  const body = (dict, from) => { let b0 = s.indexOf('stream', from) + 6; if (s[b0] === '\r') b0++; if (s[b0] === '\n') b0++; const e = s.indexOf('endstream', b0); return e < 0 ? null : buf.subarray(b0, e); };
  const readMask = n => { /* soft mask: 8-bit grey Flate */
    const at = objAt.get(n); if (at == null) return null; const st = s.indexOf('stream', at); if (st < 0) return null; const dict = s.slice(at, st);
    const w = num(dict, 'Width'), h = num(dict, 'Height'); if (!w || !h || num(dict, 'BitsPerComponent') !== 8 || !/\/FlateDecode/.test(dict) || /\/DCTDecode/.test(dict)) return null;
    try { let raw = zlib.inflateSync(body(dict, at)); const pred = (dict.match(/\/Predictor\s+(\d+)/) || [, 0])[1] | 0; if (pred >= 10) raw = unpredict(raw, w, 1, pred); if (raw.length < w * h) return null;
      let on = 0; const step = Math.max(1, Math.floor(w * h / 40000)); let tot = 0; for (let i = 0; i < w * h; i += step) { tot++; if (raw[i] > 128) on++; }
      return { w, h, data: png(w, h, 1, raw), cover: on / tot }; } catch (e) { return null; }
  };
  let pos = 0;
  while (out.length < maxCount) {
    const i = s.indexOf('/Subtype', pos); if (i < 0) break; pos = i + 8;
    if (!/^\s*\/Image/.test(s.substr(i + 8, 12))) continue;
    const dS = s.lastIndexOf('<<', i), st = s.indexOf('stream', i); if (dS < 0 || st < 0) continue;
    const dict = s.slice(dS, st), w = num(dict, 'Width'), h = num(dict, 'Height');
    const on = (s.slice(Math.max(0, dS - 24), dS).match(/(\d+)\s+\d+\s+obj\s*$/) || [])[1];
    if (on && masks.has(+on)) { bump('mask'); continue; }
    if (w < minW || h < minH) { bump('small'); continue; }
    if (w * h > maxPx || /\/ImageMask\s+true/.test(dict)) { bump('big-or-stencil'); continue; }
    if (w / h < .4 || w / h > 3.2) { bump('odd-ratio'); continue; }
    const sm = (dict.match(/\/SMask\s+(\d+)\s+\d+\s+R/) || [])[1]; let mask = null;
    if (sm) { mask = readMask(+sm); if (!mask) { bump('mask-unreadable'); continue; } if (mask.cover < .06) { bump('mask-empty'); continue; } }
    else if (/\/Mask\s+\d+\s+\d+\s+R/.test(dict)) { bump('stencil-masked'); continue; }
    const data = body(dict, i); if (!data) continue;
    const filt = ((dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/) || [, ''])[1]).replace(/[\s\[\]]/g, '');
    const key = w + 'x' + h + ':' + data.length; if (seen.has(key)) { bump('duplicate'); continue; }
    try {
      let item = null;
      if (filt === '/DCTDecode') {
        if (/DeviceCMYK/.test(dict)) { bump('cmyk'); continue; }
        if (data[0] !== 0xFF || data[1] !== 0xD8) { bump('bad-jpeg'); continue; }
        let comps = 3; for (let p = 2; p < Math.min(data.length - 10, 4000);) { if (data[p] !== 0xFF) { p++; continue; } const m = data[p + 1]; if (m >= 0xC0 && m <= 0xC2) { comps = data[p + 9]; break; } p += 2 + data.readUInt16BE(p + 2); }
        if (comps === 4) { bump('cmyk'); continue; }
        item = { ext: '.jpg', data: Buffer.from(data) };
      } else if (filt === '/FlateDecode') {
        if (/\/Indexed|\/Lab|\/Separation|\/DeviceN|\/CalCMYK|\/DeviceCMYK/.test(dict) || num(dict, 'BitsPerComponent') !== 8) { bump('flate-unsupported'); continue; }
        let raw = zlib.inflateSync(data); const pred = (dict.match(/\/Predictor\s+(\d+)/) || [, 0])[1] | 0, cols = (dict.match(/\/Colors\s+(\d+)/) || [, 0])[1] | 0;
        let ch = cols || (/DeviceGray|CalGray/.test(dict) ? 1 : /DeviceRGB|CalRGB/.test(dict) ? 3 : 0);
        if (!ch) ch = pred >= 10 ? Math.round((raw.length / h - 1) / w) : Math.round(raw.length / (w * h));
        if (ch !== 1 && ch !== 3) { bump('flate-channels'); continue; }
        if (pred >= 10) raw = unpredict(raw, w, ch, pred); if (raw.length < w * h * ch) { bump('flate-short'); continue; }
        item = { ext: '.png', data: png(w, h, ch, raw) };
      } else { bump('filter:' + filt); continue; }
      const bpp = data.length / (w * h);
      if (!mask && bpp < .12) { bump('gradient'); continue; } /* smooth backgrounds compress to almost nothing; photos do not */
      seen.add(key); out.push({ n: out.length, w, h, bpp, mask, ...item });
    } catch (err) { bump('error'); }
  }
  return out;
}
module.exports = { extract };
