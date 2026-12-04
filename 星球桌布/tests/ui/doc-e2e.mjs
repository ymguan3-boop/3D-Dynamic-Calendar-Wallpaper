// 端到端：對話頁「＋」附上 PDF／Word／Excel／md，請小公主登記裡面的行程（假服務，套用真正的 CSP）。
//   本機模式：瀏覽器讀出文字 → 本機規則找行程 → 確認卡；Groq 模式：送 /ai/cloud/doc，失敗時改用本機規則。
//   node tests/ui/doc-e2e.mjs        （需要先 node build.cjs）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('C:/Users/ymguan/.claude/skills/gpt-media/scripts/node_modules/playwright-core');
const HERE = path.dirname(fileURLToPath(import.meta.url)), PORT = 5207;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'princess-doc-'));

// ---- 最小的 zip 寫入（deflate），用來做 docx / xlsx 測試檔 ----
function crc32(buf) { let c, crc = 0xffffffff; for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function zip(files) {
  const locals = [], centrals = []; let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8'), comp = zlib.deflateRawSync(data), nm = Buffer.from(name), crc = crc32(data);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, nm, comp); centrals.push(ch, nm); off += 30 + nm.length + comp.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
const p = t => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
fs.writeFileSync(path.join(tmp, '開會通知單.docx'), zip({
  '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${
    p('宜蘭縣政府 開會通知單') + p('發文日期：中華民國115年12月1日') + p('開會事由：召開「五結閘門改善工程」第2次工作會議') + p('開會時間：115年12月10日（星期四）上午10時30分') + p('開會地點：本府第二會議室')}</w:body></w:document>`,
}));
// Excel：A 欄是日期格式的序號（46371 = 2026-12-15），B 欄是時間（0.375 = 09:00），C 欄是共用字串
fs.writeFileSync(path.join(tmp, '十二月行程.xlsx'), zip({
  'xl/sharedStrings.xml': '<sst><si><t>日期</t></si><si><t>時間</t></si><si><t>活動</t></si><si><t>部門週會</t></si><si><t>年終檢討</t></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy/m/d"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="164"/><xf numFmtId="20"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData>' +
    '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
    '<row r="2"><c r="A2" s="1"><v>46371</v></c><c r="B2" s="2"><v>0.375</v></c><c r="C2" t="s"><v>3</v></c></row>' +
    '<row r="3"><c r="A3" s="1"><v>46378</v></c><c r="B3" s="2"><v>0.583333333</v></c><c r="C3" t="s"><v>4</v></c></row>' +
    '</sheetData></worksheet>',
}));
fs.writeFileSync(path.join(tmp, '行程.md'), '# 十二月\n- 12月18日 下午2點 牙醫回診\n- 115.12.20 家庭日\n');

const server = spawn(process.execPath, [path.join(HERE, 'mock-server.cjs'), String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(r => server.stdout.once('data', r));
const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--mute-audio'] });
const results = []; let failed = 0;
const check = (name, ok, info = '') => { results.push(`${ok ? '✔' : '✖'} ${name}${info ? '　' + info : ''}`); if (!ok) failed++; };
try {
  // PDF：用 Chrome 把一張中文通知單印成 PDF（內嵌中文字型，跟一般公文 PDF 一樣需要字元對照）
  const pp = await browser.newPage();
  await pp.setContent('<html><body style="font-family:Microsoft JhengHei,sans-serif;font-size:18px"><h2>開會通知單</h2><p>發文日期：中華民國115年12月2日</p><p>主旨：召開年度水利設施檢討會議</p><p>開會時間：115年12月16日（星期三）下午2時</p><p>開會地點：本局三樓會議室</p></body></html>');
  fs.writeFileSync(path.join(tmp, '水利會議.pdf'), await pp.pdf({ format: 'A4' })); await pp.close();

  const page = await browser.newPage({ viewport: { width: 520, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/status of 503/.test(m.text())) errors.push(m.text()); });   // 503 是故意模擬的 Groq 失敗
  await page.addInitScript(() => { const fixed = new Date(2026, 11, 4, 10).getTime(), D = Date; globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : [fixed + (D.now() - window.__t0)])); } static now() { return fixed + (D.now() - window.__t0); } }; window.__t0 = D.now(); });
  const setState = s => fetch('http://127.0.0.1:' + PORT + '/mock/state', { method: 'POST', body: JSON.stringify(s) }).then(x => x.json());
  await setState({ cloud: false, docItems: null });
  await page.goto(`http://127.0.0.1:${PORT}/princess-chat.html`);
  await page.waitForTimeout(1500);
  async function attachAndSend(file, text = '') {
    await page.setInputFiles('#attachFile', path.join(tmp, file));
    await page.waitForFunction(() => !document.getElementById('attachBar').hidden && !/讀取中/.test(document.getElementById('attachName').textContent), null, { timeout: 30000 });
    if (text) await page.fill('#text', text);
    const before = await page.locator('#log').innerText();
    await page.click('#send');
    await page.waitForFunction(b => document.getElementById('log').innerText.length > b.length + 20 && !document.querySelector('.thinking'), before, { timeout: 30000 });
    await page.waitForTimeout(400);
    const all = await page.locator('#log').innerText();
    return all.slice(before.length);
  }
  // 本機模式
  let r = await attachAndSend('開會通知單.docx');
  check('本機 docx：民國年、上午10時30分、主旨當名稱', /12\/10|12 月 10|12月10/.test(r) && /10:30|上午 10:30/.test(r) && /五結閘門改善工程第2次工作會議/.test(r) && !/12\/1[^0-9]|12月1日/.test(r), r.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('text=取消').catch(() => {});
  r = await attachAndSend('十二月行程.xlsx', '幫我登記');
  check('本機 xlsx：日期與時間格式的儲存格', /2 個行程/.test(r) && /部門週會/.test(r) && /年終檢討/.test(r) && /12\/15|12月15/.test(r) && /12\/22|12月22/.test(r), r.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('text=取消').catch(() => {});
  r = await attachAndSend('水利會議.pdf');
  check('本機 pdf：讀得到中文字、發文日期不算行程', /水利設施檢討/.test(r) && /12 月 16 日（三） 下午 2:00/.test(r) && /1 個行程/.test(r), r.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('text=取消').catch(() => {});
  r = await attachAndSend('行程.md');
  check('本機 md：月日與民國點號日期', /2 個行程/.test(r) && /牙醫回診/.test(r) && /家庭日/.test(r), r.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('text=取消').catch(() => {});
  // Groq 模式：說要登記就送 /ai/cloud/doc
  await setState({ cloud: true, docItems: [{ date: '2026-12-10', time: '10:30', title: '五結閘門工作會議' }] });
  await page.reload(); await page.waitForTimeout(1500);
  await page.evaluate(() => localStorage.setItem('princess-attach-ok', '1'));
  r = await attachAndSend('開會通知單.docx', '幫我把這個登記到行事曆');
  const calls = await (await setState({})).calls.filter(c => c.url === '/ai/cloud/doc');
  check('Groq：送出文件文字與指示，用 Groq 整理的名稱', calls.length === 1 && /開會時間/.test(calls[0].body.text) && calls[0].body.name === '開會通知單.docx' && /請 Groq/.test(r) && /五結閘門工作會議/.test(r), r.replace(/\s+/g, ' ').slice(0, 160));
  await page.click('text=取消').catch(() => {});
  await setState({ docItems: null });
  r = await attachAndSend('開會通知單.docx', '登記行程');
  check('Groq 失敗：改用本機規則並說明', /沒有回應/.test(r) && /五結閘門改善工程/.test(r), r.replace(/\s+/g, ' ').slice(0, 160));
  check('沒有頁面錯誤（含 CSP）', !errors.length, errors.join(' | ').slice(0, 300));
  await page.screenshot({ path: path.join(HERE, 'doc-e2e.png') });
} finally {
  await browser.close(); server.kill(); fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(results.join('\n'));
console.log(failed ? `失敗 ${failed} 項` : '全部通過');
process.exit(failed ? 1 : 0);
