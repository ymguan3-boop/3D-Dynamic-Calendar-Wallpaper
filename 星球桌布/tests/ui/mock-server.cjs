// 對話頁測試伺服器：提供建置好的 AI Lite 資料夾，套用與 PlanetAi.cs 相同的安全標頭（CSP），
// /ai/* 用假資料回應並記錄呼叫。只用來測試頁面行為；真正的服務與資安另外用 tests/security 與 tests/groq 測。
// node tests/ui/mock-server.cjs [port]
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..', 'dist', '小公主AI-Lite-安裝包');
const cs = fs.readFileSync(path.join(__dirname, '..', '..', 'installer', 'PlanetAi.cs'), 'utf8');
const m = cs.match(/Content-Security-Policy: (default-src[\s\S]*?)\\r\\nX-Frame-Options/);
const CSP = m[1].replace(/" \+\s*\r?\n\s*"/g, '');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.gz': 'application/gzip', '.png': 'image/png', '.json': 'application/json', '.bcmap': 'application/octet-stream' };
const state = { cloud: false, stt: false, calls: [] };
http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const send = (code, body, type, extra = {}) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(type.startsWith('text/html') || /worker/.test(url) ? { 'Content-Security-Policy': CSP } : {}), ...extra }); res.end(body); };
  const json = v => send(200, JSON.stringify(v), 'application/json');
  if (url === '/mock/state') { let b = ''; req.on('data', d => b += d); req.on('end', () => { if (b) Object.assign(state, JSON.parse(b)); json(state); }); return; }
  if (url.startsWith('/ai/') && !url.startsWith('/ai/lib/') && !url.startsWith('/ai/models/')) {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      let body = {}; try { body = JSON.parse(b || '{}'); } catch {}
      if (url !== '/ai/voice') state.calls.push({ url, body: url === '/ai/transcribe' ? { audioChars: (body.audio || '').length } : body, at: Date.now() });
      if (url === '/ai/status') return json({ enabled: true, mode: state.cloud ? 'personal' : 'official', locked: false, cloudAllowed: true, cloudConfigured: true, cloudSttActive: state.cloud && state.stt, settings: {} });
      if (url === '/ai/calendar') return json({ events: [], rev: 0, alive: true });
      if (url === '/ai/state') return json({ residents: { fox: 1, sheep: 2 }, total: 3 });
      if (url === '/ai/calendar/propose') return json({ confirmToken: 'mock' + Date.now() });
      if (url === '/ai/cloud') return setTimeout(() => json({ reply: state.reply || '這是測試用的假回覆喔【1†x】。', searched: !!body.search }), state.delay || 0);   // delay：測試「思考中」
      if (url === '/ai/transcribe') return json({ text: '今天天气如何' });
      if (url === '/ai/cloud/doc') return state.docItems ? json({ intent: 'add', items: state.docItems }) : send(503, JSON.stringify({ error: { code: 'groq_unavailable' } }), 'application/json');
      if (url === '/ai/voice') return json({ start: false });
      // 記憶：記憶體內的假資料（只為測試頁面流程）
      state.mem ||= [];
      if (url === '/ai/memory/touch') return json({ days: 3, level: 1 });
      if (url === '/ai/memory/stats') return json({ enabled: true, auto: false, items: state.mem.length, familiarity: { days: 3, level: 1 } });
      if (url === '/ai/memory/add') { const it = { id: 'm' + state.mem.length, text: body.text, cat: 'A' }; state.mem.push(it); return json({ ok: true, id: it.id }); }
      if (url === '/ai/memory/recall') { const q = String(body.q || ''); const items = state.mem.filter(m => [...m.text].filter(c => q.includes(c)).length >= 2).map(m => ({ ...m, score: 0.9 })); return json({ items: items.slice(0, body.k || 3) }); }
      if (url === '/ai/memory/list') return json({ total: state.mem.length, items: state.mem });
      if (url === '/ai/memory/delete') { const n = state.mem.length; state.mem = state.mem.filter(m => m.id !== body.id); return json({ ok: true, deleted: n - state.mem.length }); }
      json({ ok: true });
    }); return;
  }
  const file = path.join(root, url === '/' ? 'princess-chat.html' : url);
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, 'not found', 'text/plain');
  send(200, fs.readFileSync(file), types[path.extname(file)] || 'application/octet-stream');
}).listen(Number(process.argv[2] || 5201), '127.0.0.1', () => console.log('mock chat server http://127.0.0.1:' + (process.argv[2] || 5201)));
