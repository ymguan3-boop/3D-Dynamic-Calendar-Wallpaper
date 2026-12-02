// 把 GPT 畫的大稻埕店屋立面（assets/cny-src/facades.png，2×2）處理成桌布用的貼圖 assets/cny-facades.webp：
// 從邊緣把白色背景（山牆上方、格子間的縫）漫延填成透明，縮成 1024×1024 的 WebP。用 Chrome 無頭模式處理，不需要另外安裝影像套件。
// node tools/make-cny-facades.cjs
const path = require('path'), fs = require('fs');
const { chromium } = require('C:/Users/ymguan/.claude/skills/gpt-media/scripts/node_modules/playwright-core');
const root = path.join(__dirname, '..');
(async () => {
  const src = 'data:image/png;base64,' + fs.readFileSync(path.join(root, 'assets/cny-src/facades.png')).toString('base64');
  const b = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const p = await b.newPage();
  const out = await p.evaluate(async src => {
    const img = new Image(); img.src = src; await img.decode();
    const S = 1024, c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, S, S);
    const im = g.getImageData(0, 0, S, S), d = im.data;
    const white = i => { const r = d[i], gg = d[i + 1], bb = d[i + 2]; return r > 236 && gg > 236 && bb > 236 && Math.max(r, gg, bb) - Math.min(r, gg, bb) < 14; };
    const seen = new Uint8Array(S * S), stack = [];
    for (let x = 0; x < S; x++) for (const y of [0, S - 1]) stack.push(y * S + x);
    for (let y = 0; y < S; y++) for (const x of [0, S - 1]) stack.push(y * S + x);
    let n = 0;
    while (stack.length) {
      const k = stack.pop(); if (seen[k]) continue; seen[k] = 1;
      if (!white(k * 4)) continue;
      d[k * 4 + 3] = 0; n++;
      const x = k % S, y = (k / S) | 0;
      if (x > 0) stack.push(k - 1); if (x < S - 1) stack.push(k + 1); if (y > 0) stack.push(k - S); if (y < S - 1) stack.push(k + S);
    }
    g.putImageData(im, 0, 0);
    return { url: c.toDataURL('image/webp', .82), cleared: n };
  }, src);
  const buf = Buffer.from(out.url.split(',')[1], 'base64');
  fs.writeFileSync(path.join(root, 'assets/cny-facades.webp'), buf);
  console.log('cny-facades.webp', buf.length, 'bytes, transparent px', out.cleared);
  await b.close();
})();
