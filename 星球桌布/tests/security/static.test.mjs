// 靜態安全檢查（不需執行服務）：送出的頁面與服務原始碼只能連到核准的網址，不得有動態執行程式碼、
// 子程序、任意檔案讀取的入口；第三方函式庫另外列出 eval／Function 使用情形供人工核對。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..', '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const OWN = ['index.html', 'control.html', 'princess-chat.html', 'open-control.html', 'princess-rig.js', 'calendar-export.js',
  'ai/princess-ai.js', 'ai/local-intent.js', 'ai/lib/tts-worker.js', 'ai/lib/tts-frontend.js', 'installer/PlanetAi.cs', 'installer/PlanetMemory.cs', 'installer/lpw.ps1'];
// 程式真正會連線的端點；說明文字裡的連結（申請金鑰頁）另列
const ALLOWED_CALL = [/^https:\/\/api\.groq\.com\/openai\/v1\/(chat\/completions|audio\/transcriptions|models)$/, /^http:\/\/127\.0\.0\.1:47826\/?$/,
  // Google 行事曆同步（使用者自己的 OAuth 用戶端；只有主要行事曆的活動）
  /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth$/, /^https:\/\/oauth2\.googleapis\.com\/(token|revoke)$/,
  /^https:\/\/www\.googleapis\.com\/calendar\/v3\/calendars\/primary\/events$/, /^https:\/\/www\.googleapis\.com\/auth\/calendar\.events$/];
const ALLOWED_LINK = [/^https:\/\/console\.groq\.com\/keys$/, /^http:\/\/www\.w3\.org\//,
  /^http:\/\/schemas\.openxmlformats\.org\//,          // Excel 匯出的 XML 命名空間字串，不會連線
  /^http:\/\/127\.0\.0\.1:$/];                        // lpw.ps1 的本機服務位址（後面接 $Port）
// 開發預覽的 three.js importmap：安裝版內嵌 three.js（EMBED），而且 CSP script-src 'self' 會擋下外部網址
const DEV_ONLY = /^index\.html: https:\/\/cdn\.jsdelivr\.net\/npm\/three$/;

test('自有程式只連到核准端點', () => {
  const found = [];
  for (const f of OWN) {
    const src = read(f).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of src.matchAll(/https?:\/\/[A-Za-z0-9.\-:]+(?:\/[A-Za-z0-9._~\/\-]*)?/g)) {
      const u = m[0].replace(/[.)]+$/, '');
      if (ALLOWED_CALL.some(r => r.test(u)) || ALLOWED_LINK.some(r => r.test(u))) continue;
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, src.indexOf('\n', m.index));
      if (/^\s*(\/\/|#|\*|<!--)/.test(line)) continue;       // 註解裡的來源說明
      found.push(`${f}: ${u}`);
    }
  }
  assert.deepEqual(found.filter(x => !DEV_ONLY.test(x)), []);
});

test('自有程式沒有動態執行程式碼或系統指令入口', () => {
  const bad = [];
  const rules = [[/\beval\s*\(/, 'eval'], [/new\s+Function\s*\(/, 'new Function'], [/child_process|require\(['"]fs['"]\)/, 'node api in page'],
    [/Process\.Start\s*\(/, 'Process.Start'], [/Invoke-Expression|\biex\b/i, 'Invoke-Expression'], [/innerHTML\s*=\s*[^'"`\s]/, 'innerHTML from variable']];
  for (const f of OWN.filter(f => !f.endsWith('lpw.ps1'))) {
    const src = read(f);
    for (const [re, name] of rules) for (const m of src.matchAll(new RegExp(re.source, re.flags + 'g'))) {
      const line = src.slice(src.lastIndexOf('\n', m.index) + 1, src.indexOf('\n', m.index));
      // 已人工審查的例外：管理視窗狀態列只插入居民數量（數字）
      if (name === 'innerHTML from variable' && line.includes("$('st').innerHTML = alive ? `桌布運作中 · 星球上有 <span class=\"count\">${count}</span>")) continue;
      bad.push(`${f}: ${name}`);
    }
  }
  // lpw.ps1 只允許啟動 Edge（Start-Process / Process.Start 只在 Start-Edge 與 Open-* 裡）
  const lpw = read('installer/lpw.ps1');
  for (const m of lpw.matchAll(/Start-Process[^\n]*/g)) if (!/msedge|\$edge|Get-EdgePath|\$exe|^Start-Process -FilePath \$uninstaller -ArgumentList 'uninstall'/i.test(m[0].trim())) bad.push('lpw.ps1: ' + m[0].trim());
  assert.deepEqual(bad, []);
});

test('服務路由白名單：沒有檔案讀取、指令執行或自訂端點的路由', () => {
  const cs = read('installer/PlanetAi.cs');
  const routes = [...cs.matchAll(/"(\/ai\/[a-z\/-]+)"/g)].map(m => m[1]);
  const forbidden = routes.filter(r => /exec|shell|file|read|cmd|run|url|endpoint|proxy|fetch/.test(r));
  assert.deepEqual(forbidden, []);
  assert.match(cs, /const string GroqUrl = "https:\/\/api\.groq\.com\/openai\/v1\/chat\/completions";/);
});

test('第三方函式庫：列出動態程式碼使用情形（人工審查依據）', () => {
  const report = {};
  for (const f of ['ai/lib/vosk.js', 'ai/lib/opencc-cn2t.js', 'ai/lib/pinyin-pro.mjs', 'ai/lib/ort.wasm.min.mjs', 'ai/lib/ort-wasm-simd-threaded.mjs']) {
    const src = read(f);
    report[f] = { eval: (src.match(/\beval\s*\(/g) || []).length, newFunction: (src.match(/new\s+Function\s*\(/g) || []).length,
      fetch: (src.match(/\bfetch\s*\(/g) || []).length, urls: [...new Set(src.match(/https?:\/\/[A-Za-z0-9.\-]+/g) || [])].slice(0, 8) };
  }
  console.log(JSON.stringify(report, null, 1));
  assert.equal(report['ai/lib/vosk.js'].newFunction, 0, 'vosk.js was patched to avoid new Function (CSP)');
});
