// 產生「電話話筒」游標：assets/phone.cur（Windows 桌面，32/48/64 三種尺寸）與 assets/phone-cursor.png（瀏覽器 CSS 用，32×32）
// 來源圖：assets/phone-source.webp（使用者提供的話筒圖片）。用無頭 Chrome 去掉白底、裁到話筒範圍，
// 再縮成游標格子左上角的 2/3（使用者要求），自己打包成 .cur（32 位元 BMP + AND 遮罩），不需要其他套件。
//   node tools/make-phone-cursor.cjs
const fs = require('fs');
const path = require('path');
const { chromium } = require('C:/Users/ymguan/.claude/skills/gpt-media/scripts/node_modules/playwright-core');
const root = path.resolve(__dirname, '..');
const SIZES = [32, 48, 64];
const ICON = 2 / 3;          // 話筒佔游標格子的比例
const HOT = 0.12 * ICON;     // 熱點：話筒圖示的左上角附近

async function render(page, src) {
  return page.evaluate(async ({ src, SIZES, ICON }) => {
    /* eslint-disable no-undef */
    const img = new Image(); img.src = src; await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, W, H), px = d.data;
    // 1. 從四邊往內填滿「接近白色」的背景，改成透明（話筒的米色外框不是純白，會保留）
    const white = i => px[i] > 235 && px[i + 1] > 235 && px[i + 2] > 235;
    const seen = new Uint8Array(W * H), stack = [];
    for (let x = 0; x < W; x++) stack.push(x, (H - 1) * W + x);
    for (let y = 0; y < H; y++) stack.push(y * W, y * W + W - 1);
    while (stack.length) {
      const p = stack.pop(); if (seen[p]) continue; seen[p] = 1;
      if (!white(p * 4)) continue;
      px[p * 4 + 3] = 0;
      const x = p % W, y = (p / W) | 0;
      if (x > 0) stack.push(p - 1); if (x < W - 1) stack.push(p + 1);
      if (y > 0) stack.push(p - W); if (y < H - 1) stack.push(p + W);
    }
    // 邊緣柔化：緊鄰透明區、偏白的像素降低不透明度，縮小後不會有白邊
    for (let p = 0; p < W * H; p++) {
      const i = p * 4; if (!px[i + 3]) continue;
      const x = p % W, y = (p / W) | 0;
      const nearClear = (x > 0 && !px[i - 1]) || (x < W - 1 && !px[i + 7]) || (y > 0 && !px[i - W * 4 + 3]) || (y < H - 1 && !px[i + W * 4 + 3]);
      if (nearClear) { const lum = (px[i] + px[i + 1] + px[i + 2]) / 3; if (lum > 200) px[i + 3] = Math.round(255 * (1 - (lum - 200) / 55) * .8); }
    }
    g.putImageData(d, 0, 0);
    // 2. 裁到話筒實際範圍
    let x0 = W, y0 = H, x1 = 0, y1 = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    // 3. 逐步縮小（每次一半）保持清晰，最後畫進游標格子左上角的 2/3
    const out = [];
    for (const size of SIZES) {
      const box = Math.round(size * ICON), k = box / Math.max(cw, ch);
      const tw = Math.max(1, Math.round(cw * k)), th = Math.max(1, Math.round(ch * k));
      let cur = document.createElement('canvas'); cur.width = cw; cur.height = ch;
      cur.getContext('2d').drawImage(c, x0, y0, cw, ch, 0, 0, cw, ch);
      while (cur.width / 2 > tw) {
        const n = document.createElement('canvas'); n.width = Math.round(cur.width / 2); n.height = Math.round(cur.height / 2);
        const ng = n.getContext('2d'); ng.imageSmoothingQuality = 'high'; ng.drawImage(cur, 0, 0, n.width, n.height); cur = n;
      }
      const f = document.createElement('canvas'); f.width = f.height = size;
      const fg = f.getContext('2d'); fg.imageSmoothingQuality = 'high';
      fg.drawImage(cur, 0, 0, tw, th);
      out.push({ size, rgba: Array.from(fg.getImageData(0, 0, size, size).data), png: f.toDataURL('image/png') });
    }
    return out;
  }, { src, SIZES, ICON });
}

function curEntry(size, rgba) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0); header.writeInt32LE(size, 4); header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12); header.writeUInt16LE(32, 14); header.writeUInt32LE(0, 16);
  const xor = Buffer.alloc(size * size * 4);
  const maskRow = Math.ceil(size / 32) * 4, and = Buffer.alloc(maskRow * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const src = (y * size + x) * 4, row = size - 1 - y, dst = (row * size + x) * 4;   // BMP 由下往上
    const a = rgba[src + 3];
    xor[dst] = rgba[src + 2]; xor[dst + 1] = rgba[src + 1]; xor[dst + 2] = rgba[src]; xor[dst + 3] = a;
    if (a === 0) and[row * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return Buffer.concat([header, xor, and]);
}

(async () => {
  const src = 'data:image/webp;base64,' + fs.readFileSync(path.join(root, 'assets', 'phone-source.webp')).toString('base64');
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const page = await browser.newPage();
  const imgs = await render(page, src);
  await browser.close();
  const entries = imgs.map(i => curEntry(i.size, i.rgba));
  const dir = Buffer.alloc(6 + 16 * imgs.length);
  dir.writeUInt16LE(0, 0); dir.writeUInt16LE(2, 2); dir.writeUInt16LE(imgs.length, 4);   // type 2 = 游標
  let offset = dir.length;
  imgs.forEach((i, n) => {
    const o = 6 + n * 16;
    dir[o] = i.size; dir[o + 1] = i.size; dir[o + 2] = 0; dir[o + 3] = 0;
    dir.writeUInt16LE(Math.round(i.size * HOT), o + 4); dir.writeUInt16LE(Math.round(i.size * HOT), o + 6);   // 熱點
    dir.writeUInt32LE(entries[n].length, o + 8); dir.writeUInt32LE(offset, o + 12);
    offset += entries[n].length;
  });
  fs.writeFileSync(path.join(root, 'assets', 'phone.cur'), Buffer.concat([dir, ...entries]));
  fs.writeFileSync(path.join(root, 'assets', 'phone-cursor.png'), Buffer.from(imgs[0].png.split(',')[1], 'base64'));
  fs.writeFileSync(path.join(root, 'assets', 'phone-cursor-64.png'), Buffer.from(imgs[2].png.split(',')[1], 'base64'));
  console.log('phone.cur', offset, 'bytes；熱點', Math.round(32 * HOT), '（32px）');
})();
