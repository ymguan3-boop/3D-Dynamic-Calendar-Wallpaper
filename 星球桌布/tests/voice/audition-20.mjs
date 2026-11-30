// 第 05 章 20 句試聽：用安裝包實際使用的聲音模型（int8 權重版）與前處理合成，產生可直接開啟的評分頁。
// node tests/voice/audition-20.mjs <onnxruntime-web 套件資料夾>
// 評分由臺灣中文使用者試聽填寫（自然度、口音、清晰度、活潑度、斷句，各 1–5 分），本程式不自行評分。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.join(import.meta.dirname, '..', '..');
const ort = await import(pathToFileURL(path.join(process.argv[2], 'dist', 'ort.node.min.mjs')).href).catch(() => import(pathToFileURL(path.join(process.argv[2], 'dist', 'ort.wasm.min.mjs')).href));
const { toIds, splitSentences } = await import(pathToFileURL(path.join(root, 'ai', 'lib', 'tts-frontend.js')).href);
export const LINES = [
  ['早安', '早安唷！今天天氣好像很不錯，要不要一起出去走走呀？'],
  ['驚喜', '哇！你真的記得我的生日嗎？我好開心喔！'],
  ['關懷', '你今天辛苦了，先喝口水，休息一下再繼續吧。'],
  ['關懷', '如果覺得累了就跟我說，我會一直在星球上陪著你的。'],
  ['長句', '明天早上九點你要去看牙醫，下午兩點還有一個簡報，晚上記得早點睡，才有精神喔。'],
  ['長句', '我剛剛幫玫瑰澆完水，狐狸跑過來說牠也想喝，結果把頭伸進水壺裡，好好笑！'],
  ['日期', '下個禮拜三是十二月十號，那天你有三個行程。'],
  ['日期', '要幫你記下 2026 年 12 月 24 日晚上七點的聖誕聚會嗎？'],
  ['時間', '現在是下午三點四十五分，離下班還有一個多小時喔。'],
  ['時間', '鬧鐘設在早上六點半，對不對？'],
  ['數字', '星球上現在有 12 位居民，其中綿羊就有 4 隻。'],
  ['數字', '今天台北氣溫 21 到 26 度，降雨機率百分之十。'],
  ['數字', '這個月你一共有 23 個行程，比上個月多了 5 個。'],
  ['英文', '你的 Email 跟 LINE 都已經設定好了喔。'],
  ['英文', '我們可以用 Excel 把行程匯出來，很方便的。'],
  ['英文', '明天的會議要討論 AI 的新功能。'],
  ['害羞', '被你這樣稱讚，我會不好意思啦……'],
  ['活潑', '流星雨來了！快看快看，許個願吧！'],
  ['提醒', '提醒你一下，十分鐘後要跟主管開會囉。'],
  ['道別', '晚安，祝你有個好夢，我們明天見！'],
];
ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
const session = await ort.InferenceSession.create(fs.readFileSync(path.join(root, 'ai', 'models', 'primetts_v2_xinran_int8w.onnx')), { logSeverityLevel: 3 });
const worker = fs.readFileSync(path.join(root, 'ai', 'lib', 'tts-worker.js'), 'utf8');
const P = Object.fromEntries(['PITCH', 'NOISE', 'LENGTH'].map(k => [k, Number(worker.match(new RegExp(k + ' = ([0-9.]+)'))[1])]));
const raise = new Function('return ' + worker.match(/function raisePitch[\s\S]*?\n}\n/)[0] + ';raisePitch')();   // build-time test script only; the shipped worker is not changed
const i64 = a => new ort.Tensor('int64', BigInt64Array.from(a, v => BigInt(v)), [1, a.length]);
const one = (t, v) => new ort.Tensor(t, t === 'int64' ? BigInt64Array.from([BigInt(v)]) : Float32Array.from([v]), [1]);
function wav(x) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  return b;
}
const rows = [];
for (const [kind, text] of LINES) {
  // 跟對話視窗一樣：依句子切段合成，段與段之間留 0.12 秒
  const parts = [];
  for (const s of splitSentences(text)) {
    const ids = toIds(s);
    const out = await session.run({ x: i64(ids.x), tone: i64(ids.tone), lang: i64(ids.lang), x_lengths: one('int64', ids.x.length), noise_scale: one('float32', P.NOISE), length_scale: one('float32', P.LENGTH * P.PITCH) });
    let y = raise(Float32Array.from(out.wav.data), P.PITCH); let m = 0; for (const v of y) m = Math.max(m, Math.abs(v)); y = y.map(v => v * 0.9 / (m || 1));
    parts.push(y, new Float32Array(1920));
  }
  const all = new Float32Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
  const name = String(rows.length + 1).padStart(2, '0') + '.wav';
  fs.mkdirSync(path.join(root, 'tests', 'voice', 'out-audition', '20句'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tests', 'voice', 'out-audition', '20句', name), wav(all));
  rows.push({ kind, text, uri: '20句/' + name });   // 獨立音檔：部分預覽器會擋下頁面內嵌的 data: 音訊
}
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dims = ['自然度', '臺灣口音', '清晰度', '活潑可愛', '斷句'];
const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>小公主聲線 20 句試聽評分</title>
<style>body{margin:0;padding:16px 16px 56px;background:#f3eadb;color:#3e2c20;font:14px "Microsoft JhengHei",sans-serif}h1{margin:0 0 6px;padding:10px 16px;border-radius:10px;color:#fdf3df;background:linear-gradient(#a7744f,#7a4c2f);font:700 18px "PMingLiU",serif;letter-spacing:.14em}
.note{font-size:12.5px;color:#7c6550;line-height:1.6}section{margin-top:10px;padding:10px 14px;border-radius:12px;background:#fbf6ea;border:1.5px dashed #bfa27b}section p{margin:0 0 6px;font-weight:700}
audio{width:100%;height:34px}.dims{display:flex;flex-wrap:wrap;gap:10px;margin-top:6px;font-size:12.5px}select{font:inherit}button{font:inherit;padding:8px 14px;border-radius:9px;border:1.5px solid #5b3a24;background:#a8432f;color:#fff;cursor:pointer;margin-top:12px}
textarea{width:100%;height:120px;margin-top:8px;font:12px monospace}.credit{position:fixed;right:10px;bottom:8px;font:12px "PMingLiU",serif;letter-spacing:.18em;padding:3px 10px;border-radius:999px;background:#fbf6ea;border:1px dashed #bfa27b}</style></head><body>
<h1>小公主聲線 20 句試聽評分</h1><div class="note">聲線：小公主可愛聲（PrimeTTS v2 Xinran，int8 權重版，本機 AI 合成語音），參數與安裝版相同（音高 ×${P.PITCH}、語調變化 ${P.NOISE}、語速 ${P.LENGTH}）。<br>每句請以 1–5 分評：${dims.join('、')}（5 分最好，目標各 ≥4）。填完按「產生評分結果」，把結果貼回給開發者。</div>
${rows.map((r, i) => `<section><p>${i + 1}.（${r.kind}）${esc(r.text)}</p><audio controls preload="none" src="${r.uri}"></audio><div class="dims">${dims.map(d => `<label>${d} <select data-i="${i}" data-d="${d}"><option value="">-</option>${[5, 4, 3, 2, 1].map(n => `<option>${n}</option>`).join('')}</select></label>`).join('')}</div></section>`).join('')}
<button id="go">產生評分結果</button><textarea id="out" readonly></textarea><div class="credit">創作人 官毅明</div>
<script>document.getElementById('go').onclick=()=>{const s={};for(const e of document.querySelectorAll('select')){if(!e.value)continue;(s[e.dataset.d]??=[]).push(+e.value)}
const avg=Object.fromEntries(Object.entries(s).map(([k,v])=>[k,{平均:+(v.reduce((a,b)=>a+b,0)/v.length).toFixed(2),已評:v.length}]));
const low=[...document.querySelectorAll('select')].filter(e=>e.value&&+e.value<4).map(e=>(+e.dataset.i+1)+'.'+e.dataset.d+'='+e.value);
document.getElementById('out').value=JSON.stringify({評分日期:new Date().toISOString().slice(0,10),平均:avg,低於4分:low},null,1)};</script></body></html>`;
const outFile = path.join(root, 'tests', 'voice', 'out-audition', '小公主聲線20句評分.html');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, html);
console.log(outFile, (html.length / 1e6).toFixed(1) + ' MB', P);
