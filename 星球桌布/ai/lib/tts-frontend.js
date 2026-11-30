// 小公主可愛聲（PrimeTTS v2 Xinran）的文字前處理：臺灣繁體中文 → 注音符號與聲調編號。
// 拼音查詢用 pinyin-pro，再套用臺灣讀音；英文字母逐一拼讀（模型的英文音素表）。
import { pinyin, customPinyin } from './pinyin-pro.mjs';

const ZHUYIN = Array.from({ length: 37 }, (_, i) => String.fromCodePoint(0x3105 + i));
const ARPA = 'AA AE AH AO AW AY B CH D DH EH ER EY F G HH IH IY JH K L M N NG OW OY P R S SH T TH UH UW V W Y Z ZH'.split(' ');
export const SYMBOLS = ['_blank', '_pad', 'UNK', 'SP', ...ZHUYIN, ...ARPA, ',', '.', '?', '!', '…', '-', "'", 'ㄭ'];
const ID = new Map(SYMBOLS.map((s, i) => [s, i]));

// 臺灣讀音（字典預設是中國讀音的詞）
customPinyin({
  '星期': 'xīng qí', '期待': 'qí dài', '日期': 'rì qí', '研究': 'yán jiù', '垃圾': 'lè sè', '品質': 'pǐn zhí', '危險': 'wéi xiǎn',
  '企鵝': 'qì é', '暫時': 'zhàn shí', '消息': 'xiāo xí', '休息': 'xiū xí', '友誼': 'yǒu yí', '法國': 'fà guó', '微笑': 'wéi xiào',
  '微風': 'wéi fēng', '什麼': 'shén me', '怎麼': 'zěn me', '這麼': 'zhè me', '那麼': 'nà me', '朋友': 'péng yǒu', '喜歡': 'xǐ huān',
  '知道': 'zhī dào', '謝謝': 'xiè xie', '地方': 'dì fāng', '東西': 'dōng xī', '玫瑰': 'méi guī', '蝴蝶': 'hú dié', '狐狸': 'hú li',
});
const PARTICLE = { '喔': 'o5', '哦': 'o5', '囉': 'luo5', '唷': 'yo5', '耶': 'ye5', '呀': 'ya5', '啦': 'la5', '嘛': 'ma5', '嗎': 'ma5', '呢': 'ne5', '啊': 'a5', '吧': 'ba5', '的': 'de5' };
const KEEP_NEUTRAL = '了著得地子們麼個';

const INITIAL = { b: 'ㄅ', p: 'ㄆ', m: 'ㄇ', f: 'ㄈ', d: 'ㄉ', t: 'ㄊ', n: 'ㄋ', l: 'ㄌ', g: 'ㄍ', k: 'ㄎ', h: 'ㄏ', j: 'ㄐ', q: 'ㄑ', x: 'ㄒ',
  zh: 'ㄓ', ch: 'ㄔ', sh: 'ㄕ', r: 'ㄖ', z: 'ㄗ', c: 'ㄘ', s: 'ㄙ' };
const FINAL = { a: 'ㄚ', o: 'ㄛ', e: 'ㄜ', 'ê': 'ㄝ', ai: 'ㄞ', ei: 'ㄟ', ao: 'ㄠ', ou: 'ㄡ', an: 'ㄢ', en: 'ㄣ', ang: 'ㄤ', eng: 'ㄥ', er: 'ㄦ',
  i: 'ㄧ', ia: 'ㄧㄚ', io: 'ㄧㄛ', ie: 'ㄧㄝ', iao: 'ㄧㄠ', iu: 'ㄧㄡ', ian: 'ㄧㄢ', in: 'ㄧㄣ', iang: 'ㄧㄤ', ing: 'ㄧㄥ',
  u: 'ㄨ', ua: 'ㄨㄚ', uo: 'ㄨㄛ', uai: 'ㄨㄞ', ui: 'ㄨㄟ', uan: 'ㄨㄢ', un: 'ㄨㄣ', uang: 'ㄨㄤ', ong: 'ㄨㄥ', ueng: 'ㄨㄥ',
  v: 'ㄩ', ve: 'ㄩㄝ', van: 'ㄩㄢ', vn: 'ㄩㄣ', iong: 'ㄩㄥ' };
const Y = { yi: 'i', ya: 'ia', yo: 'io', ye: 'ie', yao: 'iao', you: 'iu', yan: 'ian', yin: 'in', yang: 'iang', ying: 'ing', yong: 'iong', yu: 'v', yue: 've', yuan: 'van', yun: 'vn' };
const W = { wu: 'u', wa: 'ua', wo: 'uo', wai: 'uai', wei: 'ui', wan: 'uan', wen: 'un', wang: 'uang', weng: 'ueng' };

export function zhuyin(syl) {           // 'zhuan3' → { units:['ㄓ','ㄨ','ㄢ'], tone:3 }
  let tone = Number(syl.slice(-1)), s = syl.slice(0, -1);
  if (Number.isNaN(tone)) { s = syl; tone = 5; }
  if (tone === 0) tone = 5;
  s = s.replace(/ü/g, 'v');
  if (/^(zh|ch|sh|r|z|c|s)i$/.test(s)) return { units: [INITIAL[s.slice(0, -1)], 'ㄭ'], tone };
  let ini = '', fin = s;
  if (Y[s]) fin = Y[s];
  else if (W[s]) fin = W[s];
  else {
    const m = s.match(/^(zh|ch|sh|[bpmfdtnlgkhjqxrzcs])(.+)$/);
    if (m) { ini = m[1]; fin = m[2]; if (/^[jqx]$/.test(ini) && fin.startsWith('u')) fin = 'v' + fin.slice(1); }
  }
  if (!FINAL[fin]) return null;
  return { units: [...(ini ? [INITIAL[ini]] : []), ...FINAL[fin]], tone };
}

/* ---------- 數字與符號唸法 ---------- */
const CN = '零一二三四五六七八九';
const digits = s => [...String(s)].map(d => CN[d]).join('');
export function readNumber(value) {
  let n = Number(value);
  if (!Number.isFinite(n) || n >= 1e12) return digits(String(value).replace(/\D/g, ''));
  if (n === 0) return '零';
  const group = g => {                   // 0..9999
    let out = '', zero = false;
    for (const [u, name] of [[1000, '千'], [100, '百'], [10, '十'], [1, '']]) {
      const d = Math.floor(g / u) % 10;
      if (!d) { if (out) zero = true; continue; }
      if (zero) { out += '零'; zero = false; }
      out += CN[d] + name;
    }
    return out;
  };
  let out = '';
  for (const [u, name] of [[1e8, '億'], [1e4, '萬'], [1, '']]) {
    const g = Math.floor(n / u) % 10000;
    if (!g) continue;
    if (out && g < 1000) out += '零';
    out += group(g) + name;
  }
  return out.replace(/^一十/, '十');
}
const decimal = s => { const [a, b] = String(s).split('.'); return readNumber(a) + (b ? '點' + digits(b) : ''); };
// 臺灣慣用的外來詞唸法（以中文字標音，照臺灣人實際說法，不照英文字典）
const TW_SAY = [[/excel/gi, '意謝哦']];
export function normalize(text) {
  let s = String(text);
  for (const [re, say] of TW_SAY) s = s.replace(re, say);
  return s
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/（([一二三四五六日])）|\(([一二三四五六日])\)/g, (_, a, b) => '星期' + (a || b))
    .replace(/(\d{4})\s*年/g, (_, y) => digits(y) + '年')
    .replace(/(\d{4})-(\d{1,2})-(\d{1,2})/g, (_, y, m, d) => `${digits(y)}年${readNumber(m)}月${readNumber(d)}號`)
    .replace(/(?<![\d.])(1[0-2]|0?[1-9])\/(3[01]|[12]\d|0?[1-9])(?![\d.])/g, (_, m, d) => `${readNumber(m)}月${readNumber(d)}號`)
    .replace(/(\d{1,2}):(\d{2})/g, (_, h, m) => (h === '2' ? '兩' : readNumber(h)) + '點' + (+m ? (+m === 30 ? '半' : (+m < 10 ? '零' : '') + readNumber(m) + '分') : ''))
    .replace(/(-?\d+(?:\.\d+)?)\s*(?:%|％)/g, (_, v) => '百分之' + decimal(v.replace('-', '')))
    .replace(/°\s*[CＣ]|℃/g, '度')
    .replace(/(\d)\s*[~～\-–至]\s*(?=\d)/g, '$1到')
    .replace(/(?<![\d.])-(?=\d)/g, '負')
    .replace(/(?<![\d.])2(?=\s*(位|個|隻|件|次|天|點|分鐘|小時|度|則))/g, '兩')
    .replace(/\d+(?:\.\d+)?/g, decimal)
    .replace(/(?<=[㐀-鿿])\s+|\s+(?=[㐀-鿿])/g, '')      // 中文旁邊的空格不停頓
    .replace(/[，、；：]/g, ',').replace(/。|～|~/g, '.').replace(/？/g, '?').replace(/！/g, '!').replace(/……|…/g, '…')
    .replace(/[「」『』（）()《》【】"“”\s]+/g, m => (/\s/.test(m) ? ' ' : ''));
}

// 英文字母名稱（單字逐字母拼讀）
const LETTER = { A: 'EY1', B: 'B IY1', C: 'S IY1', D: 'D IY1', E: 'IY1', F: 'EH1 F', G: 'JH IY1', H: 'EY1 CH', I: 'AY1', J: 'JH EY1', K: 'K EY1',
  L: 'EH1 L', M: 'EH1 M', N: 'EH1 N', O: 'OW1', P: 'P IY1', Q: 'K Y UW1', R: 'AA1 R', S: 'EH1 S', T: 'T IY1', U: 'Y UW1', V: 'V IY1',
  W: 'D AH1 B AH0 L Y UW0', X: 'EH1 K S', Y: 'W AY1', Z: 'Z IY1' };
// 常見英文詞（臺灣日常會講的品牌與電腦用語）：整個字唸，發音取自 CMU 發音字典的 ARPAbet 標記
const WORDS = {
  email: 'IY1 M EY2 L', mail: 'M EY1 L', line: 'L AY1 N', word: 'W ER1 D', powerpoint: 'P AW1 ER0 P OY2 N T',
  outlook: 'AW1 T L UH2 K', teams: 'T IY1 M Z', zoom: 'Z UW1 M', google: 'G UW1 G AH0 L', gmail: 'JH IY1 M EY2 L', youtube: 'Y UW1 T UW2 B',
  facebook: 'F EY1 S B UH2 K', instagram: 'IH1 N S T AH0 G R AE2 M', wifi: 'W AY1 F AY2', app: 'AE1 P', apps: 'AE1 P S', iphone: 'AY1 F OW2 N',
  ipad: 'AY1 P AE2 D', android: 'AE1 N D R OY2 D', windows: 'W IH1 N D OW0 Z', chrome: 'K R OW1 M', edge: 'EH1 JH', groq: 'G R AA1 K',
  ok: 'OW2 K EY1', okay: 'OW2 K EY1', hello: 'HH AH0 L OW1', hi: 'HH AY1', bye: 'B AY1', thanks: 'TH AE1 NG K S', thank: 'TH AE1 NG K',
  you: 'Y UW1', yes: 'Y EH1 S', no: 'N OW1', sorry: 'S AA1 R IY0', party: 'P AA1 R T IY0', meeting: 'M IY1 T IH0 NG',
  online: 'AO1 N L AY2 N', offline: 'AO1 F L AY2 N', file: 'F AY1 L',
};

export function toIds(text) {
  const spoken = normalize(text);
  const items = pinyin(spoken, { type: 'all', toneType: 'num', toneSandhi: false, traditional: true, nonZh: 'spaced' });
  const phones = [], tones = [], langs = [], unknown = [];
  const push = (p, t, l) => { phones.push(p); tones.push(t); langs.push(l); };
  // 相鄰的非中文片段先接起來，英文單字才不會被切斷
  const merged = [];
  for (const it of items) { const last = merged[merged.length - 1]; if (!it.isZh && last && !last.isZh) last.origin += it.origin; else merged.push({ ...it }); }
  merged.forEach((it, i, items) => {
    const ch = it.origin;
    if (!it.isZh) {
      for (const tok of ch.match(/[A-Za-z]+|[\s\S]/g) || []) {
        if (/^[A-Za-z]+$/.test(tok)) {
          // 一般英文詞整個字唸（Email、Excel、LINE）；字典沒有的全大寫縮寫（AI、GDP）才逐字母拼
          const word = WORDS[tok.toLowerCase()];
          const seq = word ? word.split(' ') : [...tok].flatMap(c => LETTER[c.toUpperCase()].split(' '));
          for (const a of seq) { const m = a.match(/^([A-Z]+)(\d?)$/); push(m[1], Number(m[2] || 0), 1); }
          push('SP', 0, 1);
        } else if (ID.has(tok)) push(tok, 0, 0);
        else if (/\s/.test(tok)) { if (phones.length && phones[phones.length - 1] !== 'SP') push('SP', 0, 0); }
        else unknown.push(tok);
      }
      return;
    }
    {
      let py = it.pinyin;
      if (ch === '和' && !/和平|和氣|溫和|和諧/.test(spoken)) py = 'han4';
      if (PARTICLE[ch]) py = PARTICLE[ch];
      else if (/0$/.test(py) && !KEEP_NEUTRAL.includes(ch) && !(i > 0 && items[i - 1].origin === ch))
        py = pinyin(ch, { toneType: 'num', toneSandhi: false, traditional: true });   // 不套用中國式輕聲
      const z = zhuyin(py);
      if (z) z.units.forEach(u => push(u, z.tone, 0)); else unknown.push(ch);
    }
  });
  // 模型要求每個符號之間插入 blank（0）
  const blank = a => { const out = [0]; for (const v of a) out.push(v, 0); return out; };
  return { phones, unknown, x: blank(phones.map(p => ID.get(p) ?? 2)), tone: blank(tones), lang: blank(langs) };
}

// 長回覆切成一句一句：邊播邊合成下一句，每段不超過模型訓練長度
export function splitSentences(text) {
  const parts = String(text).match(/[^。！？!?…～~]+[。！？!?…～~]*/g) || [];
  const out = [];
  for (let p of parts) {
    while (p.length > 40) {
      let cut = -1; for (const m of p.slice(0, 40).matchAll(/[，,、；：]/g)) cut = m.index;
      if (cut < 8) cut = 39;
      out.push(p.slice(0, cut + 1)); p = p.slice(cut + 1);
    }
    if (/[\p{L}\p{N}]/u.test(p)) out.push(p.trim());
  }
  return out;
}
