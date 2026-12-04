// 小公主 AI Lite — 對話路由。
// 行事曆相關一律走本機（L1）：解析 → 向本機服務取得確認權杖 → 使用者確認 → 本機服務寫入。
// 非行事曆聊天依模式：公務模式只用 L1 情境模板；裝置端／個人模式在可用時才交給 L2／L3，且不給任何系統操作權。
// 回覆契約：{ reply, emotion, gesture, action, event?, events?, confirm?, choices?, source }
import { findDocEvents } from './doc-events.js';
import { classify, normalize, describeDate, describeTime, ymd, WEEK_NAME, parseCareSlots, describeCareSlots } from './local-intent.js';

export const ACTIONS = ['none', 'calendar_query', 'calendar_add', 'calendar_update', 'calendar_delete'];
export const EMOTIONS = ['idle', 'blink', 'happy', 'talk', 'shy', 'star', 'sad', 'wow'];
const pick = (a, r = Math.random) => a[Math.floor(r() * a.length)];
// 熟悉度越高，小公主願意分享的星球故事越多（0 級 2 則，最多 6 則）；沒來聊天也不會減少
const STORIES = ['昨晚有一顆流星掉到火山旁邊，狐狸跑去看，結果只撿到一顆亮亮的小石頭，牠開心了一整天！', '有一隻小鳥每天早上都會停在我的頭上唱歌，我都不敢亂動，怕牠飛走～',
  '跟你說一個秘密喔：玫瑰其實很怕冷，晚上我都會偷偷幫她把玻璃罩擦亮一點。', '小火山打嗝的時候會冒出一個煙圈，綿羊每次都想去咬，結果咬到一口空氣，好好笑！',
  '我最喜歡在路燈亮起來的時候，坐在椅子上看流星。每看到一顆，我就會想到一個想跟你說的話。', '其實我偷偷幫每顆星星取了名字，最亮的那顆，就叫做你的名字喔，嘿嘿。'];
const STORY_UNLOCK = [2, 3, 4, 6];

/* 開啟 Groq 時哪些話交給雲端。行事曆的新增、修改、刪除、查詢一律留在本機。 */
const CHAT_MARK = /多少|幾度|嗎|吗|呢|什麼|什么|怎麼|怎么|如何|為什麼|为什么|哪|誰|谁|推薦|推荐|適合|适合|好不好|要不要|可不可以|會不會|請問|聊|覺得|觉得|幫我查|帮我查|查一下|告訴我|告诉我/;
const NEEDS_SEARCH = /天氣|天气|氣溫|气温|下雨|降雨|帶傘|带伞|颱風|台风|地震|停班|停課|新聞|新闻|時事|頭條|股價|股市|股票|匯率|汇率|油價|金價|比賽|比分|戰績|賽事|上映|最新消息|最新新聞|最近的新聞|景點|營業|開放時間|票價|上網查|搜尋|搜索|查一下|現在.{0,8}(多少|價)/;
// 開啟 Groq 時，請她做事（寫信、翻譯、解釋、規劃、計算、查資料……）就算句子裡有日期，也交給 Groq，不當成行程
const GENERAL_TASK = /翻譯|翻译|翻成|譯成|英文|日文|韓文|寫一?[封篇段份首則個]|幫我寫|帮我写|擬一?[封份篇]|草稿|潤飾|改寫|解釋|解释|介紹|介绍|說明一下|規劃|规划|計畫一下|建議|建议|推薦|推荐|想一?[個些幾]|點子|教我|食譜|怎麼煮|怎麼做|算一下|計算|乘以|除以|摘要|重點|總結|比賽|贏了|輸了|股價|新聞|天氣|帶傘/;
const CAL_VERB = /登記|登记|記下|记下|記一下|记一下|新增|加入|排入|排進|行事曆|行事历|取消|刪除|删除|改到|延到|移到|提前到|提醒我|有什麼行程|有哪些行程|有沒有行程|行程表|我的行程/;
export const isGeneralTask = (p, text) => /^calendar_/.test(p.intent) && GENERAL_TASK.test(String(text)) && !CAL_VERB.test(String(text));
const LOCAL_FALLBACK = ['greet', 'self_intro', 'feeling', 'story', 'praise', 'thanks', 'bye', 'residents', 'planet'];
export function goesToCloud(p, text) {
  const s = String(text);
  if (isGeneralTask(p, s)) return true;
  switch (p.intent) {
    case 'outside_info': case 'unknown': case 'greet': case 'self_intro': case 'feeling': case 'story': case 'praise': case 'thanks': return true;
    case 'calendar_query': return !!p.weakQuery && (CHAT_MARK.test(s) || NEEDS_SEARCH.test(s));
    case 'calendar_add': return !!p.looseAdd && CHAT_MARK.test(s);
    case 'calendar_delete': case 'calendar_update': return !p.date && /怎麼|怎么|如何|為什麼|为什么/.test(s);
    case 'residents': return !/星球|居民|你家|你那|玫瑰|火山|路燈|路灯|樹苗|树苗|幾隻|几只/.test(s);
    case 'planet': return /妳|你/.test(s) && CHAT_MARK.test(s) && !/幾隻|几只|有哪些/.test(s) || !/星球|居民|你家|你那|玫瑰|火山|路燈|路灯|樹苗|树苗|幾隻|几只/.test(s);
    case 'help': return !/你(會|能|可以)|你会|有什麼功能|使用說明/.test(s);
    case 'time_now': return /美國|日本|韓國|英國|倫敦|紐約|東京|巴黎|時差/.test(s);
    case 'mute': case 'dnd_on': return s.length > 10 && CHAT_MARK.test(s);
    default: return false;
  }
}
// 雲端回覆：拿掉標籤、引用記號、排版符號與表情符號；網址保留（對話視窗會變成可點的連結，唸的時候跳過）
export const URL_RX = /https?:\/\/[^\s<>"'（）()「」【】\[\]，。、；！？]+/g;
const trimUrl = u => u.replace(/[.,;:!?'"）)]+$/, '');
export function cleanReply(text) {
  const urls = [];
  const keep = u => { const t = trimUrl(u); urls.push(t); return '\u0001' + (urls.length - 1) + '\u0002' + u.slice(t.length); };
  return String(text || '')
    .replace(/<[^>]*>/g, '').replace(/【[^】]*】|\[\d+\]/g, '')
    .replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, label, u) => (label.trim() ? label.trim() + ' ' : '') + keep(u))   // [名稱](網址) → 名稱 網址
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(URL_RX, keep)
    .replace(/[*#|>_~\x60]+/g, '').replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\u0000\u0003-\u0008\u000b-\u001f]/g, '')    // \u0001 \u0002 是上面暫存網址的記號
    .replace(/[ \t]*\n\s*/g, '\n').replace(/^[ \t]*[-•‧·]\s+/gm, '')
    .replace(/\u0001(\d+)\u0002/g, (m, i) => urls[+i]).trim().slice(0, 3000);
}
// 唸出來的文字：網址不唸
export const speakable = text => String(text || '').replace(URL_RX, '').replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').trim();
const SPECIES = { fox: '狐狸', sheep: '綿羊', rabbit: '兔子', snake: '小蛇', bird: '小鳥', butterfly: '蝴蝶',
  unicorn: '獨角獸', frog: '青蛙', swan: '天鵝', dragon: '小龍', turtle: '海龜', crab: '螃蟹', dolphin: '海豚', parrot: '鸚鵡', elf: '小精靈', reindeer: '麋鹿', husky: '哈士奇', penguin: '企鵝', nian: '年獸', firekid: '放鞭炮小孩', lioncub: '小醒獅', taxi: '計程車', scooter: '機車', bus: '公車' };

function newRequestId() {
  const b = new Uint8Array(12);
  (globalThis.crypto || require('crypto').webcrypto).getRandomValues(b);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
function eventLine(e) { return `${describeDate(e.date)} ${describeTime(e.time)}「${e.title}」`; }
function shortLine(e) {
  const [, m, d] = e.date.split('-').map(Number);
  return `${m}/${d}${e.time ? ' ' + describeTime(e.time) : ''}「${e.title}」`;
}
// 標題相似度：字元重疊比例
function similar(a, b) {
  if (!a || !b) return 0;
  if (a.includes(b) || b.includes(a)) return 1;
  const A = new Set(a), B = new Set(b);
  let n = 0; for (const c of A) if (B.has(c)) n++;
  return n / Math.max(1, Math.min(A.size, B.size));
}

/* createPrincessAI({ api, now, random, toTraditional })
   api.calendar()                   → { events, rev }          （本機服務提供的目前月曆）
   api.propose({ requestId, op, event }) → { confirmToken, expires } 或 throw
   api.commit({ requestId, confirmToken }) → { ok:true } 或 throw
   api.state()                      → { residents:{type:count}, total }
   api.mode()                       → { mode:'official'|'device'|'personal', device:bool, cloud:bool }
   api.device?(text)                → 裝置端模型（L2）回答字串；不可用時不提供
   api.cloud?(text)                 → 雲端閘道（L3）回答字串；不可用時不提供 */
export function createPrincessAI({ api, now = () => new Date(), random = Math.random, toTraditional = s => s } = {}) {
  let recent = [];         // 剛剛列出或談到的行程：「這個行程」「那些」指的就是它們
  let pending = null;      // 等待確認：{ kind:'confirm', op, event, requestId, token, summary }
  let ask = null;          // 等待補充：{ kind:'title'|'date'|'weekday'|'choose'|'time', draft, choices }
  let muted = false, dnd = false;
  const greetLog = [];     // 主動問候的時間（冷卻用）
  let familiarity = 0;     // 0–3：使用者主動來聊天的天數換算，只會解鎖話題，不會扣分
  let quiet = { on: true, start: 23, end: 7 };   // 睡眠時段：不主動問候

  const R = (reply, emotion = 'talk', extra = {}) => ({ reply, emotion, gesture: extra.gesture || '', action: extra.action || 'none', source: extra.source || 'L1', ...extra });
  const clear = () => { pending = null; ask = null; };

  /* ---------- 情境模板（L1） ---------- */
  function greeting() {
    const h = now().getHours();
    const part = h < 5 ? '夜深了' : h < 11 ? '早安' : h < 14 ? '午安' : h < 18 ? '午安' : '晚安';
    // 對「男朋友」充滿好奇：打招呼時順便問他的事
    const ask = h < 11 ? ['今天早餐吃了什麼呀？', '昨天晚上睡得好嗎？', '今天有什麼計畫，可以偷偷告訴我嗎？']
      : h < 14 ? ['午餐吃了沒？吃了什麼好吃的？', '上午忙不忙呀？', '早上有發生什麼有趣的事嗎？']
      : h < 18 ? ['下午累不累？有沒有記得喝水？', '今天工作順利嗎？跟我說說嘛～', '你現在在忙什麼呀？我好好奇喔！']
      : ['今天過得怎麼樣？我一直在等你來找我耶。', '晚餐吃了嗎？吃什麼呀？', '今天有沒有什麼開心或煩惱的事，想跟我說的？'];
    return pick([`${part}唷！你終於來找我了～${pick(ask, random)}`, `${part}呀！我剛剛還在想你呢，${pick(ask, random)}`, `${part}！${pick(ask, random)}`], random);
  }
  async function residentsReply() {
    let st;
    try { st = await api.state(); } catch { return R('我現在看不到星球上的大家，稍後再問我一次好嗎？', 'sad'); }
    const parts = Object.entries(st.residents || {}).filter(([, n]) => n > 0).map(([t, n]) => `${SPECIES[t] || t} ${n} 隻`);
    if (!parts.length) return R('星球上現在只有我和玫瑰，好安靜喔。可以在管理視窗新增居民來陪我！', 'sad');
    return R(`星球上現在有 ${st.total} 位居民：${parts.join('、')}。牠們今天都很有精神喔！`, 'happy', { gesture: 'wave' });
  }
  function planetReply() {
    return R(pick(['我的星球上有一朵住在玻璃罩裡的玫瑰、兩座會冒煙的小火山，還有一盞會自己亮起來的路燈。', '晚上常常有流星飛過喔！流星雨來的時候我會握拳替大家加油。', '綿羊很愛吃猴麵包樹苗，我得幫忙看著玫瑰，不能讓牠吃掉。'], random), 'star', { gesture: 'stars' });
  }
  const HELP = '我可以幫你：查行程（例如「明天有什麼行程」）、新增行程（例如「下週一下午兩點開會」），也可以修改或刪除行程，每次都會先請你確認。也可以問我現在幾點、星球上有哪些居民。';

  /* ---------- 行事曆 ---------- */
  async function calendar() {
    const c = await api.calendar();
    return { events: Array.isArray(c?.events) ? c.events : [], rev: c?.rev ?? 0 };
  }
  async function queryReply(p) {
    let cal;
    try { cal = await calendar(); } catch { return R('我現在讀不到行事曆，請確認桌布正在執行。', 'sad'); }
    let from, to, label;
    if (p.range) { [from, to] = p.range; label = `${from.slice(5).replace('-', '/')}～${to.slice(5).replace('-', '/')}`; }
    else if (p.date) { from = to = p.date; label = describeDate(p.date); }
    else { const t = ymd(now()); from = t; to = '9999-12-31'; label = '接下來'; }
    const list = cal.events.filter(e => e.date >= from && e.date <= to).sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99')));
    recent = list.slice(0, 10);
    if (!list.length) return R(`${label}沒有行程耶，可以好好休息一下喔～`, 'happy', { action: 'calendar_query', events: [] });
    const shown = list.slice(0, 5).map(shortLine).join('、');
    const more = list.length > 5 ? `，還有另外 ${list.length - 5} 個` : '';
    return R(`${label}有 ${list.length} 個行程喔：${shown}${more}。`, 'talk', { action: 'calendar_query', events: list });
  }
  async function proposeOp(op, event, extraNote = '') {
    const requestId = newRequestId();
    let res;
    try { res = await api.propose({ requestId, op, event }); }
    catch (e) { clear(); return R(`這個行程我沒辦法送出：${e.message || '本機服務沒有回應'}。`, 'sad'); }
    pending = { kind: 'confirm', op, event, requestId, token: res.confirmToken };
    ask = null;
    const verb = op === 'add' ? '記下' : op === 'update' ? '改成' : '刪除';
    const summary = op === 'delete' ? `刪除 ${eventLine(event)}` : `${verb} ${eventLine(event)}`;
    return R(`${extraNote}要幫你${summary}嗎？跟我說「好」，或是按「確認」就可以囉。`, 'talk', { action: 'calendar_' + op, event, confirm: { requestId, summary } });
  }
  async function addFlow(draft) {
    if (draft.issues?.includes('invalid_date')) { clear(); return R('這個日期不存在喔，可以再說一次是哪一天嗎？', 'wow'); }
    if (draft.issues?.includes('ambiguous_time')) { ask = { kind: 'time', draft }; return R('晚上 12 點是指今天晚上結束時，還是隔天凌晨呢？可以說「23 點 59 分」或「凌晨 12 點」。', 'wow'); }
    if (draft.issues?.includes('ambiguous_weekday')) {
      ask = { kind: 'weekday', draft };
      const [a, b] = draft.options;
      return R(`是今天 ${a.slice(5).replace('-', '/')}，還是下週 ${b.slice(5).replace('-', '/')} 呢？`, 'wow', { choices: [{ label: `今天 ${a.slice(5).replace('-', '/')}`, say: '今天' }, { label: `下週 ${b.slice(5).replace('-', '/')}`, say: '下週' }] });
    }
    if (!draft.date) { ask = { kind: 'date', draft }; return R('要記在哪一天呢？', 'talk'); }
    if (!draft.title) { ask = { kind: 'title', draft }; return R(`${describeDate(draft.date)}${draft.time ? ' ' + describeTime(draft.time) : ''}要記下什麼事情呢？`, 'talk'); }
    const event = { title: toTraditional(draft.title).slice(0, 40), date: draft.date, time: draft.time || '' };
    let cal; try { cal = await calendar(); } catch { cal = { events: [] }; }
    const dup = cal.events.some(e => e.date === event.date && (e.time || '') === event.time && e.title === event.title);
    const notes = [];
    if (dup) notes.push('已經有一個一模一樣的行程了，');
    if (draft.timeAssumed === 'pm') notes.push('我先當作是下午，');
    if (draft.yearAssumed) notes.push('今年的這天已經過了，我記在明年，');
    return proposeOp('add', event, notes.join(''));
  }
  // 批次行程的一行：今天（115/12/1）整天「查核」、12/7（一）上午 9:00「台北開會」
  function batchLine(e) {
    const [y, m, d] = e.date.split('-').map(Number);
    const diff = Math.round((new Date(y, m - 1, d) - new Date(now().getFullYear(), now().getMonth(), now().getDate())) / 864e5);
    const rel = { '-3': '大前天', '-2': '前天', '-1': '昨天', 0: '今天', 1: '明天', 2: '後天', 3: '大後天' }[diff];
    const day = `${y - 1911}/${m}/${d}`;
    const when = rel ? `${rel}（${day}）` : `${day}（${WEEK_NAME[new Date(y, m - 1, d).getDay()]}）`;
    return `${when}${e.time ? describeTime(e.time) : '整天'}「${e.title}」`;
  }
  // 一句話好幾個行程：一次列出、一次確認、一次寫入（全部成功或全部不寫）
  async function batchFlow(p) {
    clear();
    if (p.tooMany) return R('一次最多只能記 31 個行程喔，可以分成幾次跟我說嗎？', 'wow');
    const events = p.events.map(e => ({ title: toTraditional(e.title).slice(0, 40), date: e.date, time: e.time || '' }));
    let cal; try { cal = await calendar(); } catch { cal = { events: [] }; }
    const dups = events.filter(ev => cal.events.some(e => e.date === ev.date && (e.time || '') === ev.time && e.title === ev.title)).length;
    const requestId = newRequestId();
    let res;
    try { res = await api.propose({ requestId, op: 'add', events }); }
    catch (e) { return R(`這些行程我沒辦法送出：${e.message || '本機服務沒有回應'}。`, 'sad'); }
    pending = { kind: 'confirm', op: 'add', events, requestId, token: res.confirmToken };
    const notes = [];
    if (p.notes?.includes('period')) notes.push('沒說幾點的，我先把早上記成 9 點、下午記成 2 點，之後可以再改，');
    if (p.notes?.includes('pm')) notes.push('沒說上下午的，我先當作是下午，');
    if (dups) notes.push(`其中 ${dups} 個跟已經有的行程一模一樣，`);
    const summary = `記下 ${events.length} 個行程：` + events.map(batchLine).join('、');
    return R(`${notes.join('')}要幫你${summary}嗎？跟我說「好」，或是按「確認」就可以囉。`, 'talk', { action: 'calendar_add', events, confirm: { requestId, summary } });
  }
  // 批次的一行：取消／登記 某天「X」，或 改 明天（…）整天「X」→ 大後天（…）
  function opLine(o) {
    if (o.op === 'update') { const to = batchLine(o.event).replace(/「[^」]*」$/, ''); return `改 ${batchLine({ ...o.event, ...o.from })}→ ${to}`; }
    return (o.op === 'delete' ? '取消 ' : '登記 ') + batchLine(o.event);
  }
  // 一句話裡的取消＋登記（或好幾天的取消）：先找出要取消的行程，全部列出後一次確認、一次寫入
  async function opsFlow(p) {
    clear();
    let cal; try { cal = await calendar(); } catch { return R('我現在讀不到行事曆，請確認桌布正在執行。', 'sad'); }
    const ops = [], missing = [];
    // 找出要取消／要改期的行程：「這個行程」用剛剛談到的；沒說名稱就是那天的每一個行程（全部列出來讓你確認）
    const sources = f => {
      const t = toTraditional(f.title || ''), match = e => (!t || similar(e.title, t) >= .5) && (!f.time || (e.time || '') === f.time);
      if (f.refers && !f.dates.length) {
        const ids = new Set(recent.map(e => e.id)), hits = cal.events.filter(e => ids.has(e.id) && match(e));
        if (!hits.length) missing.push(recent.length ? '剛剛說的行程' : '你說的「這個行程」（我們還沒談到任何行程）');
        return hits;
      }
      const all = [];
      for (const date of f.dates) {
        const hits = cal.events.filter(e => e.date === date && match(e));
        if (!hits.length) missing.push(t ? `${batchLine({ date, time: f.time || '', title: t }).replace(/整天/, '')}` : `${batchLine({ date, time: '', title: '' }).replace(/整天「」$/, '')}的行程（那天沒有行程）`);
        all.push(...hits);
      }
      return all;
    };
    const has = id => ops.some(x => x.event.id === id);
    for (const o of p.ops) {
      if (o.op === 'delete') { for (const e of sources(o)) if (!has(e.id)) ops.push({ op: 'delete', event: { id: e.id, title: e.title, date: e.date, time: e.time || '' } }); }
      else if (o.op === 'move') {
        for (const e of sources(o.from)) if (!has(e.id))
          ops.push({ op: 'update', from: { date: e.date, time: e.time || '' }, event: { id: e.id, title: e.title, date: o.to.date || e.date, time: o.to.time ?? (e.time || '') } });
      } else for (const e of o.events) ops.push({ op: 'add', event: { title: toTraditional(e.title).slice(0, 40), date: e.date, time: e.time || '' } });
    }
    if (!ops.some(o => o.op !== 'add')) return R(`${missing.join('、')}，所以沒有可以取消或改期的行程喔。`, 'sad');
    if (ops.length > 31) return R('一次最多只能改 31 個行程喔，可以分成幾次跟我說嗎？', 'wow');
    const requestId = newRequestId();
    let res;
    try { res = await api.propose({ requestId, op: 'batch', ops }); }
    catch (e) { return R(`這些變更我沒辦法送出：${e.message || '本機服務沒有回應'}。`, 'sad'); }
    pending = { kind: 'confirm', op: 'batch', ops, requestId, token: res.confirmToken };
    const summary = ops.map(opLine).join('；');
    recent = ops.filter(o => o.op !== 'delete').map(o => o.event);
    const note = missing.length ? `${missing.join('、')}找不到，先跳過。` : '';
    return R(`${note}要幫你${summary}嗎？跟我說「好」，或是按「確認」就可以囉。`, 'talk', { action: 'calendar_batch', ops, confirm: { requestId, summary } });
  }
  async function findTargets(p) {
    const cal = await calendar();
    const today = ymd(now());
    let list = cal.events.filter(e => (p.date ? e.date === p.date : e.date >= today));
    if (p.refers && recent.length) { const ids = new Set(recent.map(e => e.id)); list = cal.events.filter(e => ids.has(e.id) && (!p.date || e.date === p.date)); }
    const t = p.title ? toTraditional(p.title) : '';
    if (t) list = list.filter(e => similar(e.title, t) >= .5);
    return list.sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99')));
  }
  async function changeFlow(p, op) {
    let list;
    try { list = await findTargets(p); } catch { return R('我現在讀不到行事曆，請確認桌布正在執行。', 'sad'); }
    if (!list.length) { clear(); return R(p.refers && !recent.length ? '你說的是哪一個行程呢？可以直接說日期和名稱，例如「取消明天的聚餐」。' : p.date && !p.title ? `${describeDate(p.date)}沒有行程喔。` : `我找不到${p.date ? describeDate(p.date) + '的' : ''}「${p.title || '行程'}」耶，可以說得更清楚一點嗎？`, 'sad'); }
    recent = list.slice(0, 10);
    if (list.length > 1) {
      ask = { kind: 'choose', op, p, choices: list.slice(0, 6) };
      return R(`有 ${list.length} 個符合的行程：${list.slice(0, 6).map((e, i) => `${i + 1}. ${shortLine(e)}`).join('　')}。是第幾個呢？`, 'talk', { choices: list.slice(0, 6).map((e, i) => ({ label: `${i + 1}. ${shortLine(e)}`, say: `第${i + 1}個` })) });
    }
    return changeTarget(list[0], p, op);
  }
  async function changeTarget(target, p, op) {
    if (op === 'delete') return proposeOp('delete', { id: target.id, title: target.title, date: target.date, time: target.time || '' });
    const event = { id: target.id, title: target.title, date: p.newDate || target.date, time: p.newTime ?? target.time ?? '' };
    if (!p.newDate && !p.newTime) { ask = { kind: 'newtime', target, p }; return R(`要把「${target.title}」改到什麼時候呢？`, 'talk'); }
    return proposeOp('update', event);
  }
  async function commitPending() {
    const p = pending; pending = null;
    try {
      await api.commit({ requestId: p.requestId, confirmToken: p.token });
    } catch (e) { return R(`沒有成功：${e.message || '本機服務沒有回應'}。行程沒有被修改。`, 'sad'); }
    const done = p.op === 'add' ? '記好囉' : p.op === 'update' ? '改好囉' : '刪掉囉';
    if (p.event && p.op !== 'delete') recent = [p.event];
    if (p.ops) return R(`好了！${p.ops.map(o => '已' + opLine(o)).join('；')}。`, 'happy', { gesture: 'thumb', action: 'calendar_batch', ops: p.ops, committed: true });
    if (p.events) return R(`${done}！一共 ${p.events.length} 個行程：${p.events.map(batchLine).join('、')}。`, 'happy', { gesture: 'thumb', action: 'calendar_add', events: p.events, committed: true });
    return R(`${done}！${eventLine(p.event)}。`, 'happy', { gesture: p.op === 'add' ? 'thumb' : '', action: 'calendar_' + p.op, event: p.event, committed: true });
  }

  /* ---------- 長期記憶（本機加密；不送雲端） ---------- */
  const MEM_ERR = { write_failed: '記憶本剛剛存不進去，我先保留原本的內容，等一下再請我記一次好嗎？', memory_full: '我的記憶本已經滿了，請到管理視窗整理一下記憶，再請我記喔。', memory_disabled: '記憶功能目前關著喔，可以在管理視窗的「對話」打開。', bad_text: '這句話我記不下來耶，可以換個說法嗎？' };
  async function memoryAdd(text, routine) {
    if (!api.memory) return R('我現在沒辦法記東西耶。', 'sad');
    try {
      const r = await api.memory('add', { text: toTraditional(text), confirmed: true });
      if (r.conflict) return R(`我記下了「${text}」，不過這跟我之前記得的事情好像相反，請到管理視窗確認要留哪一個喔。`, 'wow', { memory: true });
      if (routine) return R(`好喔，我記住了：「${text}」。每天到了那個時間，我會在桌布上問你一聲喔！（不想被問的話，到管理視窗關掉「記憶推理」）`, 'happy', { gesture: 'thumb', memory: true });
      return R(r.merged ? `這個我之前就記得了，已經幫你更新囉：「${text}」。` : `好喔，我記住了：「${text}」。想修改或刪除的話，可以到管理視窗的「對話」。`, 'happy', { gesture: 'thumb', memory: true });
    } catch (e) { return R(MEM_ERR[e.code] || '記憶本暫時打不開，等一下再試試看。', 'sad'); }
  }
  async function memoryQuery(text) {
    if (!api.memory) return R('我現在想不起來耶。', 'sad');
    try {
      let items = (await api.memory('recall', { q: text, k: 3 })).items || [];
      if (!items.length && /什麼|什么|哪些|關於我|关于我/.test(text)) items = ((await api.memory('list', {})).items || []).filter(i => i.cat === 'S' || i.cat === 'A').slice(0, 3);
      if (!items.length) return R('我還沒有記得跟這個有關的事情耶。你可以跟我說「記住……」，我就會記下來喔。', 'shy', { memory: true });
      return R(`我記得${items.length > 1 ? '這些' : ''}喔：${items.map(i => `「${i.text}」`).join('、')}。`, 'happy', { memory: true });
    } catch (e) { return R(MEM_ERR[e.code] || '我現在想不起來，等一下再問我好嗎？', 'sad'); }
  }
  async function memoryForget(text) {
    if (!api.memory) return R('我現在沒辦法整理記憶耶。', 'sad');
    try {
      const hit = (await api.memory('recall', { q: text || '', k: 1 })).items?.[0];
      if (!hit) return R('我沒有記得這件事喔，不用擔心。', 'happy');
      pending = { kind: 'confirm', op: 'memdel', id: hit.id, requestId: 'mem-' + hit.id, summary: `忘記「${hit.text}」` };
      return R(`要我忘記「${hit.text}」嗎？忘記之後就找不回來了喔。`, 'sad', { confirm: { requestId: pending.requestId, summary: pending.summary } });
    } catch (e) { return R(MEM_ERR[e.code] || '記憶本暫時打不開，等一下再試試看。', 'sad'); }
  }
  async function commitForget() {
    const p = pending; pending = null;
    try { await api.memory('delete', { id: p.id }); return R('好，我已經忘記了。', 'shy', { memory: true }); }
    catch { return R('沒有刪掉耶，請到管理視窗刪除看看。', 'sad'); }
  }

  /* ---------- 喜歡被關心的時段（「自訂」主動問候） ---------- */
  const CARE_Q = '你喜歡我在什麼時候關心你呢？可以說「早上、中午、晚上」，或是「早上 8 點到 10 點之間問候 2 次」喔～';
  function askCareTimes() { ask = { kind: 'careTimes', tries: 0 }; return R('我想多了解你一點！' + CARE_Q, 'shy', { gesture: 'wave', careAsk: true }); }
  async function saveCareTimes(slots) {
    if (!api.careSlots) return R('我現在沒辦法記下這個時間耶，請到管理視窗設定。', 'sad');
    try { await api.careSlots(slots); }
    catch { return R('剛剛沒有存成功，等一下再跟我說一次好嗎？', 'sad'); }
    if (!slots.length) return R('好喔！那我就照你平常來找我聊天的時間關心你，越聊我會越懂你的習慣～', 'happy', { gesture: 'thumb', careSlots: [] });
    return R(`好喔！我會在${describeCareSlots(slots)}主動關心你。想改的話，隨時跟我說「改成晚上關心我」就好～`, 'happy', { gesture: 'thumb', careSlots: slots });
  }

  /* ---------- 補充問答 ---------- */
  async function continueAsk(text, p) {
    const a = ask;
    if (a.kind === 'careTimes') {
      const slots = parseCareSlots(text);
      if (slots) { ask = null; return saveCareTimes(slots); }
      if (/都可以|隨便|随便|你決定|你决定|不知道|看你|沒差|没差|都行|都好/.test(normalize(text))) { ask = null; return saveCareTimes([]); }
      // 不是在回答時段：先處理他現在說的事，之後再輕輕提醒一次（不會把別的話當成「都可以」）
      if ((p.intent === 'unknown' || p.intent === 'empty') && normalize(text).length <= 6) { a.tries++; return R('嗯…我還聽不太出來是什麼時間耶。' + CARE_Q, 'wow'); }
      ask = null; careLater = true; return null;
    }
    if (a.kind === 'title') { ask = null; return addFlow({ ...a.draft, title: normalize(text).slice(0, 40) }); }
    if (a.kind === 'date') { if (p.date) { ask = null; return addFlow({ ...a.draft, date: p.date, time: a.draft.time || p.time, issues: [] }); } return R('還是聽不出是哪一天，可以說「下週一」或「12 月 3 號」。', 'wow'); }
    if (a.kind === 'time') { if (p.time) { ask = null; return addFlow({ ...a.draft, time: p.time, issues: a.draft.issues.filter(i => i !== 'ambiguous_time') }); } return R('可以再說一次幾點嗎？', 'wow'); }
    if (a.kind === 'weekday') {
      const s = normalize(text); let date = null;
      if (/今天|這週|这周|本週|第一|1/.test(s)) date = a.draft.options[0];
      else if (/下週|下周|下禮拜|下星期|第二|2/.test(s)) date = a.draft.options[1];
      if (!date) return R('請說「今天」或「下週」。', 'wow');
      ask = null; return addFlow({ ...a.draft, date, issues: a.draft.issues.filter(i => i !== 'ambiguous_weekday') });
    }
    if (a.kind === 'choose') {
      const s = normalize(text); const m = s.match(/(\d+)|第([一二三四五六])/);
      const n = m ? (m[1] ? Number(m[1]) : '一二三四五六'.indexOf(m[2]) + 1) : 0;
      if (!(n >= 1 && n <= a.choices.length)) return R(`請說第幾個（1 到 ${a.choices.length}）。`, 'wow');
      ask = null; return changeTarget(a.choices[n - 1], a.p, a.op);
    }
    if (a.kind === 'newtime') {
      if (!p.date && !p.time) return R('還是聽不出新的時間，可以說「後天下午三點」。', 'wow');
      ask = null; return changeTarget(a.target, { ...a.p, newDate: p.date, newTime: p.time }, 'update');
    }
    ask = null; return null;
  }

  /* ---------- L2 / L3（只負責聊天文字，沒有任何操作權） ---------- */
  async function currentMode() { try { return await api.mode(); } catch { return { mode: 'official' }; } }
  async function generative(text) {
    const m = await currentMode();
    if (m.mode === 'device' && m.device && api.device) {
      try { const r = cleanReply(await api.device(text)); if (r) return R(r, 'talk', { source: 'L2' }); } catch { /* 失敗回到 L1 */ }
    }
    return null;
  }

  // 雲端聊天的上下文：只放「聊天」的來回，行事曆內容永遠不放進來；閒置 10 分鐘就丟掉
  let chat = [], lastSearch = false, localTurn = null;
  // 本機模式聊天時，提醒可以開啟 Groq（同一段時間只提醒一次，免得每句都講）
  let groqHintAt = -Infinity;
  const canSuggestGroq = m => !!m && m.mode !== 'personal' && m.cloudAllowed !== false;
  function groqHint(m) {
    if (!canSuggestGroq(m)) return '';
    const t = now().getTime(); if (t - groqHintAt < 10 * 60000) return '';
    groqHintAt = t;
    return '想跟我多聊一點的話，到管理視窗的「對話」開啟 Groq AI，我就能陪你聊各種話題喔！';
  }
  const forgetChat = () => { chat = []; lastSearch = false; localTurn = null; };
  const CLOUD_ERROR = {
    rate_limited: '我問得太快了，Groq 要我休息一下，大概一分鐘後再問我一次好嗎？',
    gateway_error: 'Groq 剛剛沒有回答成功，可以再問我一次嗎？',
    write_failed: '我剛剛有點忙不過來，再說一次好嗎？',
    offline: '我現在連不上網路耶，等一下再試試看。行程的事情我還是可以幫你喔。',
    bad_key: 'Groq 金鑰好像不能用了，請到管理視窗的「對話」重新貼上金鑰喔。',
    model_unavailable: 'Groq 現在沒有我需要的模型，可能需要更新程式喔。',
    cloud_disabled: 'Groq AI 目前沒有開啟喔。'
  };
  async function cloudReply(text, attach) {

    // 需要最新資料才上網搜尋；剛問完天氣又只回一個地名這類追問，沿用上一次的搜尋
    const search = !attach && (NEEDS_SEARCH.test(text) || (lastSearch && text.length <= 12 && /呢[？?]?$|^那|明天|後天|週末|[縣市區][？?]?$/.test(text)));
    try {
      const reply = cleanReply(await api.cloud(text, { search, history: chat.slice(-16), ...(attach ? { attach } : {}) }));
      if (!reply) throw new Error('gateway_error');
      // 聊天紀錄只記「附了什麼」，不重送圖片或整個檔案
      const said = attach ? `${attach.kind === 'image' ? '（附上一張圖片）' : `（附上檔案「${attach.name}」）`}${text}` : text;
      chat = [...chat, { role: 'user', content: said }, { role: 'assistant', content: reply }].slice(-16); lastSearch = search;
      return R(reply, 'talk', { source: 'L3', searched: search });
    } catch (e) { return { failed: CLOUD_ERROR[e.code || e.message] || '雲端現在沒有回應，等一下再問我一次好嗎？' }; }
  }

  /* ---------- Groq 幫忙整理行程（Groq 不能寫入，只回傳欄位；一樣列出來請使用者確認） ---------- */
  const CAL_INTENTS = ['calendar_add', 'calendar_add_batch', 'calendar_batch', 'calendar_delete', 'calendar_update'];
  const SCHED_CUE = /行程|登記|登记|記下|记下|安排|取消|刪除|删除|改到|延到|開會|开会|會議|会议|查核|稽核|會勘|回診|看診|出差|拜訪|聚餐|上課|研習|報告|簡報|值班|提醒我|星期|禮拜|週[一二三四五六日天]|今天|明天|後天|下週|下禮拜|[0-9一二三四五六七八九十]+(號|日|點)/;
  const MESSY = /那邊|那裡|這邊|那个|的工作|一下|約在|约在|跟|和|與|与|一起|的事|事情|處理|处理|要|去|先|再|喔|啦|吧/;
  function needsCloudParse(p, text) {
    if (p.intent === 'unknown') return SCHED_CUE.test(text);
    if (p.intent === 'calendar_add') return !!(p.looseAdd || !p.date || !p.title || MESSY.test(p.title) || p.title.length > 10);
    if (p.intent === 'calendar_add_batch') return (p.events || []).some(e => MESSY.test(e.title) || e.title.length > 10);
    return false;   // 取消、改期、批次取消：本機已經能準確找出行程
  }
  async function cloudCalendar(text, p) {
    if (!api.cloudParse) return null;
    const m = await currentMode();
    if (m.mode !== 'personal' || !m.cloud || m.cloudCalendar === false) return null;
    if (p.refers || p.ops?.some(o => (o.from || o).refers)) return null;          // 「這個行程」靠本機記得的上下文
    let g; try { g = await api.cloudParse(text); } catch { return null; }
    const items = (g?.items || []).filter(it => it && /^\d{4}-\d{2}-\d{2}$/.test(it.date));
    if (!g || g.intent === 'none' || !items.length) return null;
    // 本機已經算出日期時，Groq 的日期要一樣才採用（防止雲端算錯日期）
    const localDates = new Set([p.date, ...(p.events || []).map(e => e.date), ...(p.ops || []).flatMap(o => (o.from || o).dates || (o.events || []).map(e => e.date))].filter(Boolean));
    const cloudDates = new Set(items.map(it => it.date));
    if (localDates.size && (localDates.size !== cloudDates.size || [...localDates].some(d => !cloudDates.has(d)))) return null;
    const note = '我請 Groq 幫忙整理了一下，';
    const tag = r => (r && r.confirm ? { ...r, reply: note + r.reply, source: 'L3', groq: true } : r);
    if (g.intent === 'add') {
      if (items.some(it => !it.title)) return null;
      const ev = items.map(it => ({ date: it.date, time: it.time || (localDates.size === 1 && p.time) || '', title: it.title }));
      return tag(ev.length === 1 ? await addFlow({ ...ev[0], issues: [] }) : await batchFlow({ events: ev, notes: [] }));
    }
    const ops = g.intent === 'delete'
      ? items.map(it => ({ op: 'delete', dates: [it.date], time: it.time || '', title: it.title || '' }))
      : items.map(it => ({ op: 'move', from: { op: 'delete', dates: [it.date], time: it.time || '', title: it.title || '' }, to: { date: g.to?.date || null, time: g.to?.time || null } }));
    if (g.intent === 'move' && !g.to?.date && !g.to?.time) return null;
    return tag(await opsFlow({ ops }));
  }

  /* ---------- 主入口 ---------- */
  // 這些意圖代表使用者換了話題，正在補問的事情就先放下
  const NEW_TOPIC = ['calendar_add_batch', 'calendar_batch', 'calendar_update', 'calendar_delete', 'memory_add', 'memory_query', 'memory_forget', 'care_times',
    'residents', 'planet', 'help', 'time_now', 'date_today', 'outside_info', 'mute', 'unmute', 'dnd_on', 'dnd_off', 'self_intro', 'bye'];
  let careLater = false;   // 問喜歡的時段時他聊了別的：回答完再提醒一次
  let laterNote = '';      // 補問或確認中換了話題：回答完新話題後補一句剛剛的事
  let dropped = '';        // 剛剛放下的確認（之後只回「好」「不要」時說明）
  const withCareLater = r => {
    if (!r) return r;
    if (laterNote && !r.confirm && !r.choices) { r = { ...r, reply: r.reply + laterNote }; laterNote = ''; }
    if (!careLater || r.confirm || r.choices || ask) return r;
    careLater = false; ask = { kind: 'careTimes', tries: 1 };
    return { ...r, reply: r.reply + '對了，你還沒跟我說喜歡我在什麼時候關心你耶，早上、中午還是晚上呢？' };
  };
  const pendingName = pd => pd.op === 'batch' ? '那幾個行程的變更' : pd.op === 'memdel' ? '忘記那件事' : `「${pd.event?.title || pd.events?.[0]?.title || '行程'}」${pd.events?.length > 1 ? `等 ${pd.events.length} 個行程` : ''}`;
  async function handle(rawText) {
    const result = withCareLater(await handleInner(rawText));
    if (!result) return result;
    const intent = classify(String(rawText), { now: now(), pending:false }).intent;
    localTurn = {text:String(rawText).slice(0,1000), reply:result.reply, intent};
    return result;
  }
  async function handleInner(rawText) {
    const text = String(rawText || '').slice(0, 1000);
    const p = classify(text, { now: now(), pending: !!pending });
    if (p.intent === 'empty') return R('我在聽喔，想跟我說什麼呢？', 'happy');
    if (pending) {
      if (p.intent === 'confirm_yes') return pending.op === 'memdel' ? commitForget() : commitPending();
      if (p.intent === 'confirm_no') { const op = pending.op; clear(); return R(op === 'memdel' ? '好喔，那我繼續記得。' : op === 'batch' ? '好喔，那就都先不動囉。' : op === 'add' ? '好喔，那就先不記囉。' : '好喔，那就保持原樣不改囉。', 'happy'); }
      // 換了話題：放棄這次確認，不寫入；回答完新話題再說一聲
      const name = pendingName(pending), verb = pending.op === 'add' ? '記' : pending.op === 'memdel' ? '做' : '改';
      laterNote = `（剛剛${pending.op === 'add' ? '要記的' : ''}${name}我先不${verb}囉，需要的話再跟我說一次。）`;
      dropped = laterNote; pending = null;
    } else if (dropped && /^(好|好的|好啊|好喔|對|是|確定|確認|ok|可以|不要|不用|算了|取消)(啊|喔|呀|的|吧)?$/i.test(normalize(text))) {
      dropped = ''; return R('剛剛那個我已經先放下了喔，要的話再完整跟我說一次，我馬上幫你處理！', 'shy');
    } else dropped = '';
    if (ask) {
      // 補問中換了話題（明確的新指令，例如查行程、批次登記、取消、記憶、居民…）：放棄舊的補問，改處理新的話題。
      // 只說「明天」「第 2 個」這種短回答，還是當成在回答她的問題。
      const fresh = ask.kind !== 'careTimes' && (NEW_TOPIC.includes(p.intent) || (p.intent === 'calendar_query' && !p.weakQuery) ||
        (ask.kind !== 'title' && p.intent === 'calendar_add' && p.title) || (ask.kind === 'title' && p.intent === 'calendar_add' && p.title && p.date));
      const question = /[？?]$|嗎$|呢$|妳|你|什麼|什么|怎麼|怎么|為什麼|为什么|如何|好不好|要不要|該不該/.test(normalize(text));
      if (!fresh && ask.kind === 'title' && question && !p.date) {
        laterNote = `（剛剛${describeDate(ask.draft.date)}${ask.draft.time ? ' ' + describeTime(ask.draft.time) : ''}要記什麼還沒說喔，想記的話再告訴我。）`;
        ask = null;
      } else if (fresh) ask = null;
      else { const r = await continueAsk(text, p); if (r) return r; }
    }
    // Groq 模式：行程句子先請 Groq 整理（日期、時間、簡潔的名稱），再走本機的確認流程
    const follow = /^(那|然後|所以|為什麼|为什么|繼續|接著|還有|再說|剛剛|你剛|好啊|可以啊|好呀|好喔|好[嗎吗]?[？?！!。]?$)/.test(text.trim());
    const chatFollow = follow && (p.intent === 'unknown' || p.intent.startsWith('confirm_') || p.weakQuery || p.looseAdd || (chat.length && p.intent === 'calendar_query' && !/行程|日曆|活動/.test(text))) && !CAL_VERB.test(text);
    if (!chatFollow && !isGeneralTask(p, text) && needsCloudParse(p, text)) {
      const g = await cloudCalendar(text, p);
      if (g) return g;
    }
    let m = null;
    if (goesToCloud(p, text) || (chat.length && chatFollow)) {
      m = await currentMode();
      if (m.mode === 'personal' && m.cloud && api.cloud) {
        const r = await cloudReply(text);
        if (!r.failed) return r;
        // 雲端失敗：有本機回答的話題照本機回答；其他的照實說明原因，不假裝知道答案
        if (!LOCAL_FALLBACK.includes(p.intent)) return R(r.failed, 'sad');
      }
    }
    if (localTurn && chatFollow && !pending && !ask) {
      if (/剛剛|剛才|再說一次|重說/.test(text)) return R(localTurn.reply);
      if (localTurn.intent === 'story') {
        const endings = ['狐狸把小石頭放到窗台上。那天晚上，牠有了自己的小星星。','後來我學會了那段旋律。現在牠唱第一句，我就接第二句。','天亮時，玫瑰把花瓣貼在玻璃上，給我留了一個小小的吻。','綿羊等了半天，下一個煙圈輕輕套在牠的角上，又飄走了。','那晚我想說的是：下次看見流星，我想和你一起數。','後來我畫了一張星圖，這樣陰天的晚上，我也找得到那顆星。'];
        const story = STORIES.findIndex(s => localTurn.reply.startsWith(s));
        if (story >= 0) return R(endings[story],'star');
      }
      return R('你想接著聊剛才的「' + localTurn.text.slice(0,40) + '」嗎？你想知道哪一部分？');
    }
    if (p.intent === 'care_times') { ask = null; return saveCareTimes(p.slots); }
    if (p.intent === 'memory_add') return memoryAdd(p.memText, p.routine);
    if (p.intent === 'memory_query') return memoryQuery(p.memText);
    if (p.intent === 'memory_forget') return memoryForget(p.memText);
    switch (p.intent) {
      case 'calendar_add': return addFlow(p);
      case 'calendar_add_batch': return batchFlow(p);
      case 'calendar_batch': return opsFlow(p);
      case 'calendar_query': return queryReply(p);
      case 'calendar_update': return changeFlow(p, 'update');
      case 'calendar_delete': return changeFlow(p, 'delete');
      case 'confirm_yes': case 'confirm_no': return R('現在沒有需要確認的事情喔。', 'talk');
      case 'greet': return R(greeting(), 'happy', { gesture: 'wave' });
      case 'self_intro': return R('我是住在這顆小星球上的小公主！平常會幫玫瑰澆水、和居民們打招呼，也可以幫你記行程喔。', 'happy', { gesture: 'wave' });
      case 'residents': return residentsReply();
      case 'planet': return planetReply();
      case 'time_now': { const d = now(); return R(`現在是${describeTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)}。`, 'talk'); }
      case 'date_today': return R(`今天是 ${describeDate(ymd(now()))}。`, 'talk');
      case 'help': return R(HELP, 'happy');
      case 'thanks': return R(pick(['不會啦！能幫上忙我很開心耶～', '嘿嘿，不用客氣啦！'], random), 'shy');
      case 'bye': return R(pick(['掰掰～我在星球上等你喔！', '好喔，晚點見啦！'], random), 'happy', { gesture: 'wave' });
      case 'mute': muted = true; return R('好，我先不出聲，改用文字陪你。', 'shy', { muted: true });
      case 'unmute': muted = false; return R('我又可以說話囉！', 'happy', { muted: false });
      case 'dnd_on': dnd = true; return R('好，我不會主動打擾你，有事再叫我。', 'shy', { dnd: true });
      case 'dnd_off': dnd = false; return R('勿擾已經關掉了，我會偶爾跟你打招呼喔。', 'happy', { dnd: false });
      case 'feeling': if (p.share) {
        // 他在分享自己的心情或今天的事：先回應他的感受，再好奇地多問一句
        const down = /不好|不太好|累|忙|煩|烦|難過|难过|傷心|伤心|生氣|生气|好氣|緊張|紧张|害怕|擔心|担心|焦慮|无聊|無聊|孤單|寂寞|想哭|罵|骂|念|唸|兇|凶|不想|加班|糟糕|倒楣|倒霉|好冷|好熱|好餓|好睏|好想睡/.test(text);
        return R(down ? pick(['聽起來今天辛苦了……抱一個！發生什麼事了？想跟我說說嗎？', '辛苦你了，先深呼吸一下好不好？我在這裡聽你說喔，是什麼事讓你不開心呢？'], random)
                      : pick(['真的嗎！聽起來很棒耶～快跟我多說一點，是什麼讓你這麼開心？', '哇，我也替你開心！然後呢然後呢？'], random), down ? 'sad' : 'happy');
      }
        return R(pick(['我今天很好！看到你來就更開心了。辛苦了，要不要喝口水休息一下？', '累了就休息一下吧，星球上的玫瑰也在陪你喔。'], random) + groqHint(m), 'shy');
      case 'story': return R(pick(STORIES.slice(0, STORY_UNLOCK[familiarity]), random) + groqHint(m), 'star', { gesture: 'stars' });
      case 'praise': return R(pick(['被你這樣說，我會害羞啦……', '嘿嘿，謝謝你！'], random) + groqHint(m), 'shy');
      case 'outside_info': return R('我現在是離線模式，看不到天氣和新聞耶。到管理視窗的「對話」開啟 Groq AI，我就可以幫你上網查囉！行程的事現在就能幫你看喔。', 'sad');
    }
    const g = await generative(text);
    if (g) return g;
    if (api.memory && /記得|記過|說過|提過/.test(text)) {
      try {
        const hit = (await api.memory('recall', { q: text, k: 1 })).items?.[0];
        if (hit && hit.score >= 0.6) return R(`我記得你說過：「${hit.text}」。`, 'shy', { source: 'L1', memory: true });
      } catch { /* 記憶沒開也沒關係 */ }
    }
    if (canSuggestGroq(m)) {
      groqHintAt = now().getTime();
      return R('這個我在本機模式還回答不了耶……到管理視窗的「對話」開啟 Groq AI，我就能陪你聊各種話題，也能上網查天氣和新聞喔！行程和星球居民的事，現在就可以問我。', 'wow');
    }
    return R(`欸，我還聽不太懂這句話耶……${pick(['可以問我行程，或是星球上有哪些居民喔。', '要不要試試看「明天有什麼行程」？'], random)}`, 'wow');
  }

  /* 主動問候：預設冷卻 15 分鐘、每小時最多 2 次；勿擾時不問候 */
  function inQuiet(h) { return quiet.on && (quiet.start > quiet.end ? (h >= quiet.start || h < quiet.end) : (h >= quiet.start && h < quiet.end)); }
  function proactiveGreeting(cooldownMin = 15, perHour = 2) {
    if (dnd || perHour <= 0 || inQuiet(now().getHours())) return null;
    const t = now().getTime();
    while (greetLog.length && t - greetLog[0] > 3600e3) greetLog.shift();
    if (greetLog.length >= perHour) return null;
    if (greetLog.length && t - greetLog[greetLog.length - 1] < cooldownMin * 60e3) return null;
    greetLog.push(t);
    return R(greeting(), 'happy', { gesture: 'wave', proactive: true });
  }

  // 「＋」附上檔案並說要登記行程：Groq 模式請 Groq 從整份文件找行程（失敗就改用本機規則），本機模式直接用本機規則；
  //  一律先出確認卡，使用者按「確認」才寫進行事曆
  const DOC_SCHED = /登記|登记|排進|排进|加入|加到|放進|放进|記到|记到|建立|新增|匯入|导入|行程|行事曆|行事历|日程|開會|开会/;
  async function docSchedule(text, attach, m) {
    const cloudOk = m.mode === 'personal' && m.cloud && m.cloudCalendar !== false && api.docEvents;
    let events = [], groq = false;
    if (cloudOk) {
      try {
        const g = await api.docEvents({ text: attach.text, ask: String(text || '').slice(0, 300), name: attach.name });
        events = (g?.items || []).filter(it => it && /^\d{4}-\d{2}-\d{2}$/.test(it.date) && it.title).map(it => ({ date: it.date, time: it.time || '', title: it.title }));
        groq = events.length > 0;
      } catch { /* 改用本機規則 */ }
    }
    if (!events.length) events = findDocEvents(attach.text, now(), attach.name).events;
    const nm = `「${attach.name}」`;
    if (!events.length) return R(`我在${nm}裡沒有找到寫了日期的行程耶。可以跟我說是哪一天、幾點、什麼事，我幫你登記。`, 'wow');
    if (events.length > 31) events = events.slice(0, 31);
    const r = events.length === 1 ? await addFlow({ ...events[0], issues: [] }) : await batchFlow({ events, notes: [] });
    const lead = `我${groq ? '請 Groq 幫忙' : ''}從${nm}找到 ${events.length} 個行程${cloudOk && !groq ? '（Groq 這次沒有回應，我先用自己的方法找的，日期請再看一下）' : ''}，`;
    return r && r.confirm ? { ...r, reply: lead + r.reply, ...(groq ? { source: 'L3', groq: true } : {}) } : r;
  }
  // 「＋」附上圖片或檔案請她看：問內容只在 Groq 模式，直接交給 Groq；要登記行程的走 docSchedule
  async function askAbout(text, attach) {
    const m = await currentMode();
    const cloud = m.mode === 'personal' && m.cloud && api.cloud;
    if (attach.kind === 'text' && (DOC_SCHED.test(String(text || '')) || !cloud)) return docSchedule(text, attach, m);
    if (!cloud) return R('看圖片和檔案要先開啟 Groq AI 喔！到管理視窗的「對話」選 Groq AI 就可以了。', 'wow');
    const q = String(text || '').trim().slice(0, 1000) || (attach.kind === 'image' ? '請幫我看看這張圖片，說明一下內容。' : '請幫我看看這個檔案，整理重點給我。');
    const r = await cloudReply(q, attach);
    if (!r.failed) return r;
    return R(r.failed === CLOUD_ERROR.model_unavailable ? 'Groq 現在沒有能看圖片的模型耶，可以先把圖片裡的文字打給我，或晚點再試試看。' : r.failed, 'sad');
  }
  // 確認卡片上的「修改」：只改要登記的行程名稱，日期時間不變；改完重新送出一張新的確認
  async function editPending(titles) {
    const p = pending;
    if (!p || p.kind !== 'confirm' || p.op !== 'add') return R('現在沒有可以修改的行程喔。', 'talk');
    const src = p.events || [p.event];
    const ev = src.map((e, i) => ({ date: e.date, time: e.time || '', title: String(titles?.[i] ?? e.title).replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) }));
    if (ev.some(e => !e.title)) return R('行程名稱不能空白喔，再改一次好嗎？', 'wow', { keepPending: true });
    pending = null;
    const r = p.events ? await batchFlow({ events: ev, notes: [] }) : await addFlow({ ...ev[0], issues: [] });
    return r.confirm ? { ...r, reply: '改好了！' + r.reply } : r;
  }

  return {
    handle, proactiveGreeting, askCareTimes, editPending, ask: askAbout,
    confirm: () => pending ? (pending.op === 'memdel' ? commitForget() : commitPending()) : Promise.resolve(R('現在沒有需要確認的事情喔。')),
    set familiarity(v) { familiarity = Math.max(0, Math.min(3, v | 0)); }, get familiarity() { return familiarity; },
    set quietHours(v) { quiet = { ...quiet, ...v }; },
    cancel: () => { const had = pending; clear(); return R(had ? (had.op === 'memdel' ? '好喔，那我繼續記得。' : '好喔，已經取消了，行程沒有變動。') : '好的喔。', 'happy'); },
    forgetChat,
    get pending() { return pending ? { ...pending, token: undefined } : null; },
    get muted() { return muted; }, set muted(v) { muted = !!v; },
    get dnd() { return dnd; }, set dnd(v) { dnd = !!v; }
  };
}
