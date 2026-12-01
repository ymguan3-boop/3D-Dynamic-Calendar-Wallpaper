// 小公主可愛聲的合成工作執行緒：PrimeTTS v2（Xinran，Apache-2.0）+ ONNX Runtime Web（WASM），完全在本機執行。
// 參數是使用者試聽後選定的 D 版「自然柔和」（2026-12-01）：語調變化 0.60、長度 1.02、音高與共鳴 +6%。
import * as ort from './ort.wasm.min.mjs';
import { toIds } from './tts-frontend.js';

const PITCH = 1.06, NOISE = 0.60, LENGTH = 1.02, RATE = 16000;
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
// voice：聲線參數（音高、語調變化、長度），沒給就用預設；只接受合理範圍
const clamp = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
async function synthesize(text, speed = 1, voice = {}) {
  const ids = toIds(text);
  if (!ids.phones.length) return new Float32Array(0);
  const pitch = clamp(voice.pitch, 1, 1.25, PITCH), noise = clamp(voice.noise, 0.3, 1, NOISE), length = clamp(voice.length, 0.8, 1.3, LENGTH);
  const out = await session.run({ x: int64(ids.x), tone: int64(ids.tone), lang: int64(ids.lang), x_lengths: scalar('int64', ids.x.length),
    noise_scale: scalar('float32', noise), length_scale: scalar('float32', length * pitch / clamp(speed, 0.7, 1.5, 1)) });   // speed：語速（1 = 原本）
  const y = pitch > 1.001 ? raisePitch(Float32Array.from(out.wav.data), pitch) : Float32Array.from(out.wav.data);
  let peak = 0; for (const v of y) peak = Math.max(peak, Math.abs(v));
  if (peak > 0) { const g = 0.9 / peak; for (let i = 0; i < y.length; i++) y[i] *= g; }
  return y;
}
let queue = Promise.resolve();
self.onmessage = e => {
  const { id, text, modelUrl, speed, voice } = e.data;
  queue = queue.then(async () => {
    try {
      await load(modelUrl);
      const samples = text ? await synthesize(text, speed, voice || {}) : new Float32Array(0);
      self.postMessage({ id, rate: RATE, samples }, [samples.buffer]);
    } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }); }
  });
};
