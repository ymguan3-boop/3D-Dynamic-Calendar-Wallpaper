// 端到端：建置後的桌布頁 + 假的本機服務（/data、/ai/feed）+ Playwright 模擬時鐘。
// 檢查桌布上的提醒／關心泡泡出現的時間、點擊關閉、勿擾，以及滑鼠移到小公主身上的游標。
//   node tests/ui/care-e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/ymguan/.claude/skills/gpt-media/scripts/node_modules/playwright-core');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = path.join(ROOT, 'dist', '小公主AI-Lite-安裝包');
const PORT = 47915;
const care = { every: 60, before: 10, dnd: false, remindInDnd: true, quiet: true, callMe: '毅明哥哥' };
const cal = { rev: 1, events: [{ id: 't1', date: '2026-12-01', time: '14:00', title: '縣政府查核', color: '#a8432f' }] };
const srv = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const json = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
  if (url === '/data') return json({ 'planet-wallpaper-calendar': JSON.stringify(cal) });
  if (url === '/ai/feed') return json({ onPhone: false, speech: { seq: 0 }, subtitles: true, maskTitles: false, care });
  if (url.startsWith('/ai/') || url.startsWith('/desktop') || url.startsWith('/wallpaper-state') || url === '/cmds') return json({});
  const f = path.join(DIST, url === '/' ? 'index.html' : url);
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': f.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise(r => srv.listen(PORT, '127.0.0.1', r));
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = []; page.on('pageerror', e => errors.push(e.message));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log((ok ? '✔ ' : '✖ ') + name + (detail ? '  — ' + detail : '')); };
const note = () => page.evaluate(() => { const n = document.getElementById('careNote'); return { show: n.classList.contains('show'), text: n.textContent }; });
// jump：跳到 ms 之後（中間的計時器只跑一次，像電腦睡眠後醒來），再實際跑 3 秒，讓每 2 秒一次的檢查與畫面更新跑到
const jump = async ms => { if (ms > 3000) await page.clock.fastForward(ms - 3000); await page.clock.runFor(Math.max(0, Math.min(ms, 3000))); };
const nowMs = () => page.evaluate(() => Date.now());
const hms = t => new Date(t).toTimeString().slice(0, 8);
const careState = () => page.evaluate(() => JSON.parse(localStorage.getItem('planet-wallpaper-care') || 'null'));

await page.clock.install({ time: new Date(2026, 11, 1, 13, 40, 0) });
await page.goto(`http://127.0.0.1:${PORT}/index.html?wallpaper&desktopInput=e2etoken`);
// 等桌布拿到設定（排程從這一刻開始計時）
let st = null;
for (let i = 0; i < 60 && !st; i++) { await page.clock.runFor(2000); st = await careState(); }
check('頁面沒有錯誤', errors.length === 0, errors.join(' | '));
check('桌布已收到關心／提醒設定', !!st, st ? '排程起算 ' + hms(st.lastCare) : '');
const remindAt = new Date(2026, 11, 1, 13, 50, 0).getTime();

// ---- 行程提醒（14:00 的行程，10 分鐘前）----
await jump(remindAt - 4000 - await nowMs());
let n = await note();
check('提醒時間前 4 秒還沒出現', !n.show, hms(await nowMs()));
await jump(6000);
n = await note();
check('13:50 準時顯示行程提醒', n.show && /毅明哥哥，再 10 分鐘（下午 2:00）就是「縣政府查核」/.test(n.text), `${hms(await nowMs())} ${n.text}`);
await page.screenshot({ path: path.join(ROOT, 'tests', 'ui', 'care-remind.png') });
// 點一下泡泡就關閉
const box = await page.locator('#careNote').boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
await page.clock.runFor(500);
n = await note();
check('點一下泡泡就關閉', !n.show, hms(await nowMs()));

// ---- 定時關心（每 60 分鐘，從排程起算時間開始）----
st = await careState();
const careAt = st.lastCare + 60 * 60e3;
await jump(careAt - 6000 - await nowMs());
n = await note();
check('關心時間前 6 秒還沒出現', !n.show, hms(await nowMs()));
await jump(8000);
n = await note();
check('滿 1 小時小公主主動關心（好奇地問他）', n.show && n.text.includes('💌 小公主：毅明哥哥，') && /[？?]/.test(n.text), `${hms(await nowMs())}（預定 ${hms(careAt)}）${n.text}`);
const fired = (await careState()).lastCare;
check('關心時間誤差 2 秒內', n.show && Math.abs(fired - careAt) <= 2000, `實際 ${hms(fired)}，預定 ${hms(careAt)}`);
await page.screenshot({ path: path.join(ROOT, 'tests', 'ui', 'care-care.png') });
// 關心泡泡約 45 秒後自動收起
await jump(50000);
check('關心泡泡約 45 秒後自動收起', !(await note()).show, hms(await nowMs()));

// ---- 勿擾：下一次關心時間到了也不出現 ----
care.dnd = true;
await page.clock.runFor(2000);                  // 讓桌布讀到新的設定
const next = (await careState()).lastCare + 60 * 60e3;
await jump(next + 8000 - await nowMs());
n = await note();
check('勿擾時，下一次關心時間到了也不出現', !n.show, `${hms(await nowMs())}（原本預定 ${hms(next)}）`);
care.dnd = false;

// ---- 游標：瀏覽器模式（不是桌布模式）下，小公主身上是電話圖示 ----
await page.goto(`http://127.0.0.1:${PORT}/index.html`);
for (let i = 0; i < 30 && !(await page.$('canvas')); i++) await page.clock.runFor(1000);
await page.clock.runFor(4000);
const cursor = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  if (!c) return { err: '找不到畫布' };
  for (let y = 0; y < innerHeight; y += 6) for (let x = 0; x < innerWidth; x += 6) {
    c.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
    if (c.style.cursor.startsWith('url(')) {
      const hit = { x, y, cursor: c.style.cursor.slice(0, 32) };
      c.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5, bubbles: true }));
      return { ...hit, away: c.style.cursor };
    }
  }
  return { err: '整個畫面都沒有出現電話游標' };
});
check('滑鼠移到小公主身上變成電話游標', !cursor.err, cursor.err || `(${cursor.x},${cursor.y}) ${cursor.cursor}…`);
check('移開後恢復一般游標', !cursor.err && cursor.away === '', cursor.err ? '' : `移開後 cursor="${cursor.away}"`);

await browser.close(); srv.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length} / ${results.length} 通過`);
process.exit(failed.length ? 1 : 0);
