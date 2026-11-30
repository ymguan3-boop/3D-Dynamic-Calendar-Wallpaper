// 把試聽音檔嵌進單一 HTML（可直接點兩下開啟）：node make-audition-page.cjs
const fs = require('fs'), path = require('path');
const dir = path.join(__dirname, 'out-audition');
const rep = JSON.parse(fs.readFileSync(path.join(dir, 'report.json'), 'utf8'));
const uri = f => 'data:audio/wav;base64,' + fs.readFileSync(f).toString('base64');
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const cols = [['a-original', '① PrimeTTS 原聲'], ['b-cute', '② 可愛（音高 +8%）'], ['c-cuter', '③ 更可愛（音高 +15%）']];
const base = rep.items.filter(i => i.style === 'a-original');
const rows = base.map((it, k) => {
  const n = String(k + 1).padStart(2, '0');
  const cells = cols.map(([s, label]) => `<label>${label}<audio controls preload="none" src="${uri(path.join(dir, `${s}-${n}.wav`))}"></audio></label>`).join('');
  const win = `<label class="ref">對照：Windows 雅婷（未調音）<audio controls preload="none" src="${uri(path.join(__dirname, 'out-auditionwin', `yating-${n}.wav`))}"></audio></label>`;
  return `<section><p>${k + 1}. ${esc(it.text)}</p><div>${cells}${win}</div></section>`;
}).join('');
fs.writeFileSync(path.join(dir, '小公主聲線試聽.html'), `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>小公主聲線試聽</title>
<style>body{margin:0;padding:16px 16px 52px;background:#f3eadb;color:#3e2c20;font:14px "Microsoft JhengHei",sans-serif}
h1{margin:0 0 6px;padding:10px 16px;border-radius:10px;color:#fdf3df;background:linear-gradient(#a7744f,#7a4c2f);font:700 18px "PMingLiU",serif;letter-spacing:.14em}
.note{font-size:12.5px;color:#7c6550;line-height:1.6}section{margin-top:12px;padding:10px 14px;border-radius:12px;background:#fbf6ea;border:1.5px dashed #bfa27b}
section p{margin:0 0 8px;font-weight:700}section div{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:8px}
label{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#5b3a24}audio{width:100%;height:34px}.ref{opacity:.8}
.credit{position:fixed;right:10px;bottom:8px;font:12px "PMingLiU",serif;letter-spacing:.18em;padding:3px 10px;border-radius:999px;background:#fbf6ea;border:1px dashed #bfa27b}</style></head><body>
<h1>小公主聲線試聽</h1><div class="note">PrimeTTS v2（Xinran）在這台電腦上離線合成，AI 合成語音。②③ 是把音高與共鳴一起調高。<br>對照組的雅婷沒有套用程式目前的音調設定，要比較實際效果請按對話視窗的「試聽」。</div>${rows}<div class="credit">創作人 官毅明</div></body></html>`);
console.log('ok');
