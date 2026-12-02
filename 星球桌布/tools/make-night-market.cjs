// 夜市攤車模型（使用者提供的 Tripo GLB）縮小後放進桌布：貼圖縮成 512×512 JPEG，幾何不變。
// 來源：tools/viewer/nm/*.glb（不放進版本庫）→ 輸出 assets/night-market/stall-01.glb …
// 只改寫 GLB 裡的圖片資料與 bufferView 位置；用 Chrome 無頭模式縮圖，不需要另外安裝套件。
// node tools/make-night-market.cjs
const fs = require('fs'), path = require('path');
const { chromium } = require('C:/Users/ymguan/.claude/skills/gpt-media/scripts/node_modules/playwright-core');
const root = path.join(__dirname, '..'), src = path.join(root, 'tools/viewer/nm'), out = path.join(root, 'assets/night-market');
const SIZE = 512, QUALITY = .82;
function readGlb(buf) {
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('not glb');
  let off = 12, json = null, bin = null;
  while (off < buf.length) {
    const len = buf.readUInt32LE(off), type = buf.readUInt32LE(off + 4), data = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8')); else if (type === 0x004e4942) bin = data;
    off += 8 + len;
  }
  return { json, bin };
}
function writeGlb(json, bin) {
  const pad = (b, c) => b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - b.length % 4, c)]) : b;
  const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(bin, 0);
  const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
  const ch = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.writeUInt32LE(type, 4); return h; };
  return Buffer.concat([head, ch(j.length, 0x4e4f534a), j, ch(b.length, 0x004e4942), b]);
}
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const files = fs.readdirSync(src).filter(f => f.endsWith('.glb')).sort();
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage();
  let total = 0;
  for (let n = 0; n < files.length; n++) {
    const { json, bin } = readGlb(fs.readFileSync(path.join(src, files[n])));
    const views = json.bufferViews.map(v => bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength));
    for (const img of json.images || []) {
      const data = views[img.bufferView];
      const url = await page.evaluate(async ({ b64, mime, size, q }) => {
        const im = new Image(); im.src = `data:${mime};base64,${b64}`; await im.decode();
        const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, size, size);
        return c.toDataURL('image/jpeg', q);
      }, { b64: data.toString('base64'), mime: img.mimeType || 'image/png', size: SIZE, q: QUALITY });
      views[img.bufferView] = Buffer.from(url.split(',')[1], 'base64'); img.mimeType = 'image/jpeg';
    }
    // 依原順序重新排 bufferView（4 位元組對齊）
    const parts = []; let off = 0;
    json.bufferViews.forEach((v, i) => { const pad = (4 - off % 4) % 4; if (pad) { parts.push(Buffer.alloc(pad)); off += pad; } v.byteOffset = off; v.byteLength = views[i].length; parts.push(views[i]); off += views[i].length; });
    const newBin = Buffer.concat(parts); json.buffers = [{ byteLength: newBin.length }];
    const glb = writeGlb(json, newBin), name = `stall-${String(n + 1).padStart(2, '0')}.glb`;
    fs.writeFileSync(path.join(out, name), glb); total += glb.length;
    console.log(name, files[n].slice(14, 22), glb.length);
  }
  await browser.close();
  console.log('total', total);
})();
