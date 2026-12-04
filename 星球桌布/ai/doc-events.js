// 小公主 AI Lite — 從文件文字（開會通知單、行事曆表格、會議紀錄…）找出行程，本機規則，不用網路
//   findDocEvents(text, now) → { events:[{date,time,title}], title }
//   支援：民國年（115年12月10日、115/12/10、115.12.10）、西元年、只寫月日（12月10日、12/10）
//         上午／下午 10時30分、14:00、10點；通知單的「主旨／開會事由／會議名稱」當行程名稱；表格一列一筆
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const FW = s => s.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[／]/g, '/').replace(/[：]/g, ':').replace(/[．]/g, '.').replace(/　/g, ' ');

// 日期：回傳 [{ date, index, length }]
const DATE_RX = [
  { rx: /(?:民國)?\s*(\d{2,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g, f: m => [+m[1] + (+m[1] < 1000 ? 1911 : 0), +m[2], +m[3]] },
  { rx: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g, f: m => [+m[1], +m[2], +m[3]] },
  { rx: /(?<![\d.])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?![\d])/g, f: m => [+m[1], +m[2], +m[3]] },
  { rx: /(?<![\d.])(\d{2,3})[/.](\d{1,2})[/.](\d{1,2})(?![\d.])/g, f: m => [+m[1] + 1911, +m[2], +m[3]] },
  { rx: /(?<![\d年/.])(\d{1,2})\s*月\s*(\d{1,2})\s*[日號号]/g, f: m => [0, +m[1], +m[2]] },
  { rx: /(?<![\d/.:])(\d{1,2})\/(\d{1,2})(?![\d/:])/g, f: m => [0, +m[1], +m[2]] },
];
function findDates(s, now) {
  const out = [], taken = [];
  for (const { rx, f } of DATE_RX) for (const m of s.matchAll(rx)) {
    const a = m.index, b = a + m[0].length;
    if (taken.some(([x, y]) => a < y && b > x)) continue;
    let [y, mo, d] = f(m);
    if (!y) {                                   // 沒寫年：取今天前 30 天以後最近的那一天
      y = now.getFullYear();
      const t = new Date(y, mo - 1, d);
      if (t < new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30)) y++;
    }
    const dt = new Date(y, mo - 1, d);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || dt.getMonth() !== mo - 1 || y < 2000 || y > 2100) continue;
    taken.push([a, b]); out.push({ date: ymd(dt), index: a, length: m[0].length });
  }
  return out.sort((p, q) => p.index - q.index);
}
// 時間：第一個時間（「上午10時至12時」取開始）
const CN = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
function findTime(s) {
  const m = s.match(/(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2}|十[一二]?|[一二兩三四五六七八九])\s*(?::|時|點)\s*(\d{1,2}|半)?\s*分?/);
  if (!m) return null;
  let h = /^\d+$/.test(m[2]) ? +m[2] : CN[m[2]];
  const mi = m[3] === '半' ? 30 : m[3] ? +m[3] : 0;
  if (/下午|傍晚|晚上/.test(m[1] || '') && h < 12) h += 12;
  if (m[1] === '中午' && h < 11) h += 12;
  if (!m[1] && !/:/.test(m[0]) && h >= 1 && h <= 6) h += 12;     // 「2點」沒寫上下午，上班行程多半是下午
  if (h > 23 || mi > 59) return null;
  return { time: `${pad(h)}:${pad(mi)}`, index: m.index, length: m[0].length };
}
const FIELD = /^\s*(?:[一二三四五六七八九十]+、|\d+[.、]\s*)?(主旨|開會事由|會議事由|事由|會議名稱|活動名稱|課程名稱|名稱|案由|會議)\s*[:：]\s*(.+)$/;
const PLACE = /^\s*(?:[一二三四五六七八九十]+、|\d+[.、]\s*)?(開會地點|會議地點|地點|地址)\s*[:：]\s*(.+)$/;
const cleanTitle = t => t.replace(/[\t ]+/g, ' ').replace(/^\s*(?:[-*+>#]+|\d+[.)、])\s+/, '').replace(/^[\s,，、:：;；.。\-—至到~～]+|[\s,，、:：;；.。\-—至到~～]+$/g, '')
  .replace(/^(請|敬請|檢送|有關|關於|謹訂於|訂於|定於|茲訂於|茲定於)/, '').replace(/[，,。].*$/, '').trim();
const shortTitle = t => {
  t = cleanTitle(t).replace(/^(召開|舉行|辦理)/, '').replace(/[，,].*$/, '');
  const m = t.match(/(召開|舉行|辦理)\s*[「『]?(.{2,24}?)[」』]?(?:會議)?(?:，|,|。|$)/);
  if (m) t = m[2];
  t = t.replace(/[「」『』]/g, '').replace(/(，|,).*/, '');
  return t.length > 24 ? t.slice(0, 24) : t;
};
export function findDocEvents(raw, now = new Date(), fileName = '') {
  const text = FW(String(raw || '')).slice(0, 20000);
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  let docTitle = '', place = '';
  for (const l of lines) { const m = l.match(FIELD); if (m && !docTitle && m[2].length >= 2) docTitle = shortTitle(m[2]); const p = l.match(PLACE); if (p && !place) place = cleanTitle(p[2]).slice(0, 16); }
  if (!docTitle) docTitle = String(fileName).replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 20);
  const events = [], seen = new Set();
  const push = (date, time, title) => {
    title = cleanTitle(title || '').slice(0, 40); if (!title) return;
    const key = date + '|' + time + '|' + title; if (seen.has(key) || events.length >= 31) return;
    seen.add(key); events.push({ date, time, title });
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/發文日期|發文字號|印製日期|列印日期|填表日期|製表日期|更新日期|回覆期限|報名截止|截止日期|出生/.test(line)) continue;   // 公文的日期欄位不是行程
    const ds = findDates(line, now); if (!ds.length) continue;
    // 時間：同一行沒有就看下一行（通知單常把日期和時間拆兩行）
    let tm = findTime(line.slice(ds[ds.length - 1].index + ds[ds.length - 1].length)) || findTime(line.replace(/\d{2,4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/g, ' '));
    if (!tm && lines[i + 1] && !findDates(lines[i + 1], now).length && /^\s*(時間|上午|下午|晚上|中午|\d{1,2}[:：時])/.test(lines[i + 1])) tm = findTime(lines[i + 1]);
    // 名稱：表格列的其他欄位、同一行去掉日期時間後的文字，都沒有就用通知單的主旨
    let rest = line;
    for (const d of ds.slice().reverse()) rest = rest.slice(0, d.index) + ' ' + rest.slice(d.index + d.length);
    rest = rest.replace(/(凌晨|早上|上午|中午|下午|傍晚|晚上)?\s*\d{1,2}\s*(?::|時|點)\s*(\d{1,2}|半)?\s*分?/g, ' ').replace(/[（(]\s*(星期|週|周)?[一二三四五六日天]\s*[)）]/g, ' ')
      .replace(/(星期|週|周|禮拜)[一二三四五六日天]/g, ' ').replace(/^(.*?)(開會時間|會議時間|活動時間|開會日期|會議日期|活動日期|時間|日期)\s*[:：]?/, '$1').replace(/[至到~～\-–—]\s*$/, '').replace(/^\s*[至到~～\-–—]/, '');
    const cells = rest.split('\t').map(cleanTitle).filter(c => c.length >= 2 && !/^[\d\s:.\-/]+$/.test(c));
    let title = cells.length ? cells[0] : cleanTitle(rest);
    if (FIELD.test(line) || /^(開會時間|會議時間|活動時間|開會日期|會議日期|活動日期|時間|日期)/.test(line) || title.length < 2 || /^(地點|地址)/.test(title)) title = docTitle;
    else if (title.length > 24) title = shortTitle(title);
    if (title === docTitle && place && title.length + place.length <= 22) title += `（${place}）`;
    for (const d of ds) {
      if (ds.length > 1 && /[至到~～\-–—]/.test(line.slice(ds[0].index + ds[0].length, ds[1]?.index)) && d !== ds[0] && ds.length === 2) {
        // 「12月10日至12月12日」：連續幾天，每天一筆（最多 7 天）
        const P = s => { const [y, m, dd] = s.split('-').map(Number); return new Date(y, m - 1, dd); }, a = P(ds[0].date), b = P(d.date);
        for (let x = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 1), k = 0; x <= b && k < 7; x.setDate(x.getDate() + 1), k++) push(ymd(x), tm ? tm.time : '', title);
        continue;
      }
      push(d.date, tm ? tm.time : '', title);
    }
  }
  return { events, title: docTitle };
}
