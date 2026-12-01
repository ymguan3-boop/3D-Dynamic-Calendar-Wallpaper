// 小公主可愛聲的合成工作執行緒：PrimeTTS v2（Xinran，Apache-2.0）+ ONNX Runtime Web（WASM），完全在本機執行。
// 參數是使用者試聽後選定的版本：語調變化 0.85、語速 1.08、音高與共鳴 +15%。
import * as ort from './ort.wasm.min.mjs';
import { toIds } from './tts-frontend.js';

const PITCH = 1.15, NOISE = 0.85, LENGTH = 1.08, RATE = 16000;
let session = null, loading = null;
function load(modelUrl) {
  if (!loading) loading = (async () => {
    ort.env.wasm.wasmPaths = new URL('./', import.meta.url).href;
    ort.env.wasm.numThreads = 1;         // 本機頁面沒有跨來源隔離，使用單執行緒
    ort.env.logLevel = 'error';
    const res = await fetch(modelUrl);
    if (!res.ok) throw new Error('model ' + res.status);
    session = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()), { logSeverityLevel: 3 });
  })().catch(e => { loading = null; throw e; });
  return loading;
}
// 加窗 sinc 重新取樣（含低通）：調高音高時，高頻不會摺回來變成刺耳的雜音
function raisePitch(x, f) {
  const n = Math.floor(x.length / f), y = new Float32Array(n), cutoff = 0.95 / f, R = 24;
  for (let i = 0; i < n; i++) {
    const t = i * f, c = Math.floor(t); let acc = 0, sum = 0;
    for (let j = c - R + 1; j <= c + R; j++) {
      const d = t - j, s = d === 0 ? cutoff : Math.sin(Math.PI * cutoff * d) / (Math.PI * d), w = 0.5 + 0.5 * Math.cos(Math.PI * d / R);
      sum += s * w; acc += (x[j] || 0) * s * w;
    }
    y[i] = acc / (sum || 1);
  }
  return y;
}
const int64 = a => new ort.Tensor('int64', BigInt64Array.from(a, v => BigInt(v)), [1, a.length]);
const scalar = (type, v) => new ort.Tensor(type, type === 'int64' ? BigInt64Array.from([BigInt(v)]) : Float32Array.from([v]), [1]);
async function synthesize(text, speed = 1) {
  const ids = toIds(text);
  if (!ids.phones.length) return new Float32Array(0);
  const out = await session.run({ x: int64(ids.x), tone: int64(ids.tone), lang: int64(ids.lang), x_lengths: scalar('int64', ids.x.length),
    noise_scale: scalar('float32', NOISE), length_scale: scalar('float32', LENGTH * PITCH / Math.min(1.5, Math.max(0.7, Number(speed) || 1))) });   // speed：語速（1 = 原本）
  const y = raisePitch(Float32Array.from(out.wav.data), PITCH);
  let peak = 0; for (const v of y) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) { const g = 0.9 / peak; for (let i = 0; i < y.length; i++) y[i] *= g; }
  return y;
}
let queue = Promise.resolve();
self.onmessage = e => {
  const { id, text, modelUrl, speed } = e.data;
  queue = queue.then(async () => {
    try {
      await load(modelUrl);
      const samples = text ? await synthesize(text, speed) : new Float32Array(0);
      self.postMessage({ id, rate: RATE, samples }, [samples.buffer]);
    } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
  });
};
