// 小公主 AI Lite — 在瀏覽器裡把附件檔案讀成純文字（不上傳、不用外部服務）
//   readDocText(file) → { text, kind:'pdf'|'docx'|'xlsx'|'pptx'|'text' }
//   docx / xlsx / pptx 是 zip：用瀏覽器內建的 DecompressionStream 解開，只讀需要的 XML
//   PDF 用 pdf.js（Apache-2.0，ai/lib/pdf.min.mjs），中文字型的對照表放在 ai/lib/pdfcmap-*.bcmap
export const DOC_EXT = /\.(pdf|docx|xlsx|xlsm|pptx|txt|md|markdown|csv|tsv|json|log|xml|html?|ini|srt)$/i;
const MAX_CHARS = 20000;

// ---- zip ----
async function inflateRaw(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const out = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(out).arrayBuffer());
}
export async function unzip(buf, want) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf), files = {};
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not zip');
  const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + el + cl;
    if (!want(name)) continue;
    const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true), raw = u8.subarray(start, start + csize);
    if (csize > 30e6) continue;
    files[name] = method === 0 ? raw : method === 8 ? await inflateRaw(raw) : null;
  }
  return files;
}
const xmlText = b => new TextDecoder().decode(b);
const unesc = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');

// ---- Word ----
export function docxXmlToText(xml) {
  return unesc(xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:tc>/g, '\t').replace(/<\/w:p>/g, '\n').replace(/<\/w:tr>/g, '\n')
    .replace(/<w:delText[^>]*>[\s\S]*?<\/w:delText>/g, '').replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
// ---- Excel ----
const BUILTIN_DATE = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]), BUILTIN_TIME = new Set([18, 19, 20, 21, 45, 46, 47]);
const pad = n => String(n).padStart(2, '0');
export function excelSerial(v, kind) {
  const ms = Math.round((v - 25569) * 864e5), d = new Date(ms);
  const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  if (kind === 'time') return time;
  return v % 1 ? `${date} ${time}` : date;
}
export function xlsxToText(files) {
  const shared = [];
  const ss = files['xl/sharedStrings.xml'] && xmlText(files['xl/sharedStrings.xml']);
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unesc([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')));
  // 儲存格格式：哪些是日期、哪些是時間
  const fmtKind = {}, xfKind = [];
  const st = files['xl/styles.xml'] && xmlText(files['xl/styles.xml']);
  if (st) {
    for (const m of st.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
      const code = unesc(m[2]).replace(/"[^"]*"|\[[^\]]*\]/g, '');
      fmtKind[m[1]] = /[yd]/i.test(code) || /e|g/.test(code) ? 'date' : /h|s/i.test(code) ? 'time' : '';
    }
    const xfs = st.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/);
    if (xfs) for (const m of xfs[1].matchAll(/<xf [^>]*?numFmtId="(\d+)"/g)) { const id = +m[1]; xfKind.push(fmtKind[id] || (BUILTIN_DATE.has(id) ? 'date' : BUILTIN_TIME.has(id) ? 'time' : '')); }
  }
  const sheets = Object.keys(files).filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)));
  const out = [];
  for (const name of sheets) {
    const xml = xmlText(files[name]);
    for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of row[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attr = c[1], body = c[2] || '', t = (attr.match(/\bt="(\w+)"/) || [])[1], s = +((attr.match(/\bs="(\d+)"/) || [])[1] || 0);
        const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        let val = '';
        if (t === 's') val = shared[+v] ?? '';
        else if (t === 'inlineStr') val = unesc([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
        else if (v != null && xfKind[s] && !isNaN(+v)) val = excelSerial(+v, xfKind[s]);
        else if (v != null) val = unesc(v);
        cells.push(val);
      }
      const line = cells.join('\t').replace(/\t+$/, '');
      if (line.trim()) out.push(line);
    }
    out.push('');
  }
  return out.join('\n').trim();
}
// ---- PowerPoint ----
function pptxToText(files) {
  return Object.keys(files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))
    .map(n => unesc(xmlText(files[n]).replace(/<\/a:p>/g, '\n').replace(/<[^>]+>/g, '')).trim()).join('\n\n');
}
// ---- PDF ----
let pdfjs = null;
const RADICAL = { '⺠': '民', '⻑': '長', '⻝': '食', '⻄': '西', '⻋': '车', '⻔': '门', '⻚': '頁', '⻛': '風', '⻢': '馬', '⻣': '骨', '⻤': '鬼', '⻥': '魚', '⻨': '麥', '⻩': '黃', '⻬': '齊', '⻮': '齒', '⻯': '龍', '⻳': '龜', '⺟': '母', '⺢': '民', '⺫': '目', '⺬': '示', '⺮': '竹', '⺶': '羊', '⺹': '老', '⻆': '角', '⻌': '辶', '⻊': '足' };
async function pdfToText(buf) {
  if (!pdfjs) { pdfjs = await import('/ai/lib/pdf.min.mjs'); pdfjs.GlobalWorkerOptions.workerSrc = '/ai/lib/pdf.worker.min.mjs'; }
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: '/ai/lib/pdfcmap-', cMapPacked: true, isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
  const pages = [];
  let total = 0;
  for (let i = 1; i <= Math.min(doc.numPages, 40) && total < MAX_CHARS; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    let line = '', lastY = null, txt = '';
    for (const it of tc.items) {
      const y = it.transform ? Math.round(it.transform[5]) : lastY;
      if (lastY !== null && y !== lastY && Math.abs(y - lastY) > 2) { txt += line.trimEnd() + '\n'; line = ''; }
      line += it.str + (it.hasEOL ? '\n' : ''); lastY = y;
    }
    txt += line;
    pages.push(txt.trim()); total += txt.length;
  }
  doc.destroy?.();
  // 有些 PDF 的字型把「日、月、水」對到外觀一樣的康熙部首字元（⽇⽉⽔），統一換回一般漢字
  return pages.join('\n\n').normalize('NFKC').replace(/[⺀-⻿]/g, c => RADICAL[c] || c);
}

export async function readDocText(file) {
  const name = file.name || '', ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
  let text = '', kind = 'text';
  if (ext === 'pdf') { kind = 'pdf'; text = await pdfToText(await file.arrayBuffer()); }
  else if (ext === 'docx') { kind = 'docx'; const f = await unzip(await file.arrayBuffer(), n => n === 'word/document.xml'); if (!f['word/document.xml']) throw new Error('bad docx'); text = docxXmlToText(xmlText(f['word/document.xml'])); }
  else if (ext === 'xlsx' || ext === 'xlsm') { kind = 'xlsx'; text = xlsxToText(await unzip(await file.arrayBuffer(), n => /^xl\/(sharedStrings|styles|worksheets\/sheet\d+)\.xml$/.test(n))); }
  else if (ext === 'pptx') { kind = 'pptx'; text = pptxToText(await unzip(await file.arrayBuffer(), n => /^ppt\/slides\/slide\d+\.xml$/.test(n))); }
  else text = await file.text();
  text = text.replace(/\r\n?/g, '\n').replace(/\u0000/g, '');
  const cut = text.length > MAX_CHARS;
  return { text: cut ? text.slice(0, MAX_CHARS) : text, kind, cut };
}
