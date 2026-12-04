// 小公主 AI Lite — L1 本機核心：文字正規化、日期時間解析、意圖分類。
// 純 JavaScript、無外部相依、不連網；瀏覽器與 Node（測試）共用。
// 所有日期以呼叫端傳入的 now（本機 Windows 時區的 Date）為準。

/* ---------------- 正規化 ---------------- */
const FULL = /[！-～]/g;
export function normalize(text) {
  let s = String(text ?? '').replace(FULL, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0)).replace(/　/g, ' ');
  // Vosk 會在詞與詞之間加空白；中文字之間的空白去掉，英數之間保留一個
  s = s.replace(/([㐀-鿿])\s+(?=[㐀-鿿])/g, '$1').replace(/\s+/g, ' ').trim();
  return s.replace(/[，、]/g, '，').replace(/[。！？!?]+$/g, '').toLowerCase();
}

/* ---------------- 中文數字 ---------------- */
const DIGIT = { 零: 0, 〇: 0, 一: 1, 壹: 1, 二: 2, 貳: 2, 兩: 2, 两: 2, 三: 3, 參: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陸: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9 };
const NUM = '[0-9零〇一二兩两三四五六七八九十]+';
export function cnNumber(str) {
  if (str == null || str === '') return null;
  if (/^\d+$/.test(str)) return Number(str);
  let total = 0, cur = 0, seen = false;
  for (const ch of str) {
    if (ch in DIGIT) { cur = DIGIT[ch]; seen = true; }
    else if (ch === '十') { total += (cur || 1) * 10; cur = 0; seen = true; }
    else if (ch === '百') { total += (cur || 1) * 100; cur = 0; seen = true; }
    else return null;
  }
  return seen ? total + cur : null;
}
// 民國年 / 年份字串（如「一一五」逐位讀）
function yearNumber(str) {
  if (/^\d+$/.test(str)) return Number(str);
  if ([...str].every(c => c in DIGIT)) return Number([...str].map(c => DIGIT[c]).join(''));
  return cnNumber(str);
}

/* ---------------- 日期工具 ---------------- */
const pad = n => String(n).padStart(2, '0');
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (y, m, d) => new Date(y, m - 1, d);
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export function validDate(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2200)) return false;
  const t = at(y, m, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
}
const WEEKDAY = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0, 七: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 0 };
export const WEEK_NAME = ['日', '一', '二', '三', '四', '五', '六'];
// 以週一為一週的開始
const mondayOf = d => addDays(startOfDay(d), -((d.getDay() + 6) % 7));
const weekdayIn = (monday, wd) => addDays(monday, (wd + 6) % 7);

/* ---------------- 日期解析 ----------------
   回傳 { date:'YYYY-MM-DD' } 或 { range:[start,end] } 或 { error:'invalid_date'|'ambiguous_weekday'|... }，
   另附 match（原文中被辨識的片段）。找不到日期時回傳 null。 */
const WK = '(?:週|周|星期|禮拜|礼拜)';
const WD = '([一二三四五六日天七1-7])';
export function parseDate(text, now = new Date()) {
  const s = normalize(text);
  const today = startOfDay(now);
  let m;
  // 西元或民國年月日：2026年11月30日、民國115年11月30日、115年11月30日、2026/11/30、115/11/30、2026-11-30
  if ((m = s.match(new RegExp(`(?:民國|民国)?(\\d{2,4}|[〇零一二三四五六七八九]{2,4})年(${NUM})月(${NUM})(?:日|號|号)?`)))) {
    let y = yearNumber(m[1]); const mo = cnNumber(m[2]), d = cnNumber(m[3]);
    if (/民國|民国/.test(m[0]) || y < 1000) y += 1911;
    return validDate(y, mo, d) ? { date: ymd(at(y, mo, d)), match: m[0] } : { error: 'invalid_date', match: m[0] };
  }
  if ((m = s.match(/(?:民國|民国)?(\d{2,4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/))) {
    let y = Number(m[1]); const mo = Number(m[2]), d = Number(m[3]);
    if (/民國|民国/.test(m[0]) || y < 1000) y += 1911;
    return validDate(y, mo, d) ? { date: ymd(at(y, mo, d)), match: m[0] } : { error: 'invalid_date', match: m[0] };
  }
  // 月日（沒寫年）：取最接近的未來日期；已過的日期視為明年
  if ((m = s.match(new RegExp(`(下個月|下个月|这个月|這個月|本月)?(${NUM})月(${NUM})(?:日|號|号)`))) || (m = s.match(/(下個月|下个月)?(\d{1,2})\/(\d{1,2})(?![\d\/])/))) {
    const mo = cnNumber(m[2]), d = cnNumber(m[3]);
    let y = today.getFullYear();
    if (!validDate(y, mo, d) && !validDate(y + 1, mo, d)) return { error: 'invalid_date', match: m[0] };
    if (!validDate(y, mo, d) || at(y, mo, d) < today) y += 1;
    if (!validDate(y, mo, d)) return { error: 'invalid_date', match: m[0] };
    return { date: ymd(at(y, mo, d)), match: m[0], assumedYear: y !== today.getFullYear() };
  }
  // 下個月 N 號 / N 號
  if ((m = s.match(new RegExp(`(下個月|下个月|這個月|这个月|本月)?(${NUM})(?:日|號|号)(?!\\d)`)))) {
    const d = cnNumber(m[2]);
    let y = today.getFullYear(), mo = today.getMonth() + 1;
    if (m[1] && /下/.test(m[1])) { mo += 1; if (mo > 12) { mo = 1; y += 1; } }
    else if (!m[1] && validDate(y, mo, d) && at(y, mo, d) < today) { mo += 1; if (mo > 12) { mo = 1; y += 1; } }
    return validDate(y, mo, d) ? { date: ymd(at(y, mo, d)), match: m[0] } : { error: 'invalid_date', match: m[0] };
  }
  // 只有月份（查詢用）：12月、十二月 → 那個月的範圍；已過的月份視為明年
  if ((m = s.match(new RegExp(`(?<![0-9零〇一二兩两三四五六七八九十])(${NUM})月(?![0-9零〇一二兩两三四五六七八九十]|底|初)`)))) {
    const mo = cnNumber(m[1]);
    if (mo >= 1 && mo <= 12) {
      const y = today.getFullYear() + (mo < today.getMonth() + 1 ? 1 : 0);
      return { range: [ymd(at(y, mo, 1)), ymd(new Date(y, mo, 0))], match: m[0] };
    }
  }
  // 月底、月初
  if ((m = s.match(/(下個月|下个月)?(月底|月初)/))) {
    let y = today.getFullYear(), mo = today.getMonth() + 1;
    if (m[1]) { mo += 1; if (mo > 12) { mo = 1; y += 1; } }
    const d = m[2] === '月底' ? new Date(y, mo, 0).getDate() : 1;
    return { date: ymd(at(y, mo, d)), match: m[0] };
  }
  // N 天後
  if ((m = s.match(new RegExp(`(${NUM})(?:天|日)(?:後|后|之後|之后|以後|以后)`)))) {
    const n = cnNumber(m[1]);
    if (n != null && n <= 366) return { date: ymd(addDays(today, n)), match: m[0] };
  }
  // 相對日
  const REL = [['大後天|大后天', 3], ['後天|后天', 2], ['明天|明日|明早|明晚|明天晚上', 1], ['今天|今日|今晚|今早|今天晚上|今兒', 0], ['昨天|昨日', -1], ['前天', -2]];
  for (const [re, n] of REL) if ((m = s.match(new RegExp(re)))) return { date: ymd(addDays(today, n)), match: m[0] };
  // 週幾：下下週X、下週X、這週X、上週X、週X
  if ((m = s.match(new RegExp(`(下下|下|这|這|本|上)?(?:個|个)?${WK}${WD}`)))) {
    const wd = WEEKDAY[m[2]], pre = m[1] || '';
    let monday = mondayOf(today);
    if (pre === '下下') monday = addDays(monday, 14);
    else if (pre === '下') monday = addDays(monday, 7);
    else if (pre === '上') monday = addDays(monday, -7);
    let d = weekdayIn(monday, wd);
    if (!pre) {
      if (wd === today.getDay()) return { error: 'ambiguous_weekday', match: m[0], options: [ymd(today), ymd(addDays(today, 7))] };
      if (d < today) d = addDays(d, 7);       // 沒說「這週／下週」時取接下來的那一天
    }
    return { date: ymd(d), match: m[0] };
  }
  // 範圍（查詢用）
  if ((m = s.match(new RegExp(`(下下|下|这|這|本|上)(?:個|个)?${WK}(?![一二三四五六日天七1-7])`)))) {
    let monday = mondayOf(today);
    if (m[1] === '下下') monday = addDays(monday, 14);
    else if (m[1] === '下') monday = addDays(monday, 7);
    else if (m[1] === '上') monday = addDays(monday, -7);
    return { range: [ymd(monday), ymd(addDays(monday, 6))], match: m[0] };
  }
  if ((m = s.match(/(這個月|这个月|本月|下個月|下个月|上個月|上个月)/))) {
    let y = today.getFullYear(), mo = today.getMonth() + (/下/.test(m[1]) ? 1 : /上/.test(m[1]) ? -1 : 0);
    const first = new Date(y, mo, 1), last = new Date(y, mo + 1, 0);
    return { range: [ymd(first), ymd(last)], match: m[0] };
  }
  if ((m = s.match(/(接下來|接下来|最近|之後|之后|未來|未来)(?:幾天|几天|一週|一周|七天)?/))) {
    return { range: [ymd(today), ymd(addDays(today, 7))], match: m[0] };
  }
  return null;
}

/* ---------------- 時間解析 ----------------
   回傳 { time:'HH:MM', assumed:'pm'|null } 或 { error:'ambiguous_time'|'invalid_time' } 或 null */
const PERIODS = [
  ['凌晨|半夜', 'night'], ['早上|早晨|清晨|上午|早|明早|今早', 'am'], ['中午|午間', 'noon'],
  ['下午|午後|午后', 'pm'], ['傍晚', 'evening'], ['晚上|晚間|晚间|夜裡|夜里|夜晚|今晚|明晚|晚', 'evening']
];
export function parseTime(text) {
  const s = normalize(text);
  let period = null, m;
  for (const [re, p] of PERIODS) if (new RegExp(re).test(s)) { period = p; break; }
  let h = null, min = 0, matched = null;
  if ((m = s.match(/(\d{1,2}):(\d{2})/))) { h = Number(m[1]); min = Number(m[2]); matched = m[0]; }
  else if ((m = s.match(new RegExp(`(${NUM})(?:點|点|時|时)(?:(半)|(一刻)|(三刻)|(${NUM})(?:分)?)?`)))) {
    h = cnNumber(m[1]); matched = m[0];
    if (m[2]) min = 30; else if (m[3]) min = 15; else if (m[4]) min = 45; else if (m[5]) min = cnNumber(m[5]);
  } else if (period === 'noon' && /中午/.test(s)) { return { time: '12:00', assumed: null, match: '中午' }; }
  if (h == null) return null;
  if (min == null || min > 59 || h > 24) return { error: 'invalid_time', match: matched };
  let assumed = null;
  if (h === 24) h = 0;
  if (period === 'evening' && h === 12) return { error: 'ambiguous_time', match: matched };   // 晚上 12 點：今天結束還是隔天凌晨？
  if (period === 'pm' || period === 'evening') { if (h < 12) h += 12; }
  else if (period === 'noon') { if (h < 11) h += 12; }
  else if (period === 'night') { if (h === 12) h = 0; }
  else if (period === 'am') { if (h === 12) h = 0; }
  else if (h >= 1 && h <= 6 && !/(\d{1,2}):(\d{2})/.test(s)) { h += 12; assumed = 'pm'; }   // 沒說上下午：1～6 點視為下午
  if (h > 23) return { error: 'invalid_time', match: matched };
  return { time: `${pad(h)}:${pad(min)}`, assumed, match: matched };
}
export function describeTime(hm) {
  if (!hm) return '整天';
  const [h, m] = hm.split(':').map(Number);
  const p = h < 5 ? '凌晨' : h < 12 ? '上午' : h === 12 ? '中午' : h < 18 ? '下午' : '晚上';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${p} ${h12}:${pad(m)}`;
}
export function describeDate(dateStr) {
  const [y, mo, d] = dateStr.split('-').map(Number);
  return `${y} 年 ${mo} 月 ${d} 日（${WEEK_NAME[at(y, mo, d).getDay()]}）`;
}

/* ---------------- 意圖分類 ---------------- */
const RX = {
  confirmYes: /^(好|好的|好啊|好喔|好呀|對|對的|是|是的|確定|確認|沒錯|没错|可以|嗯|恩|要|ok|okay|yes|行|就這樣|就这样|麻煩了|拜託|拜托)(啊|喔|呀|的|呦|吧)?$/,
  confirmNo: /^(不要|不用|不對|不对|不是|取消|算了|錯了|错了|不行|no|先不要|等等|不了)(啊|喔|呀|吧)?$/,
  delete: /(刪除|删除|刪掉|删掉|移除|拿掉|去掉|不用.*了|取消(?!靜音|静音|勿擾|勿扰))/,
  update: /(改到|改成|改為|改为|延到|延後|延后|提前到|提早到|挪到|移到|換到|换到|調到|调到|調整|调整|更改|修改|改期|改時間|改时间)/,
  add: /(新增|加入|加個|加一個|加上|安排|排(?:個|一個)?|記下|记下|記錄|记录|記一下|记一下|幫我記|帮我记|提醒我|預約|预约|約了|约了|登記|登记|建立|建一個|寫下|写下)/,
  query: /(有(沒有)?安排(嗎|吗|了嗎|了吗)|安排了(嗎|吗)|有什麼|有什么|有哪些|什麼行程|什么行程|行程(呢|嗎|吗)?$|查(?:一下|詢|询|看|查)|看看|有沒有|有没有|空嗎|空吗|有空|忙嗎|忙吗|安排了什麼|安排了什么|要做什麼|要做什么|幾點開始|几点开始|行事曆|行事历|行程表)/,
  // 明確的新增動詞（「有什麼安排」裡的「安排」不算）
  addVerb: /(新增|加入|加個|加一個|加上|記下|记下|記錄|记录|記一下|记一下|幫我記|帮我记|提醒我|預約|预约|登記|登记|建立|建一個|寫下|写下|幫我安排|帮我安排|安排一個|安排个)/,
  eventNoun: /(開會|开会|會議|会议|看醫生|看医生|回診|聚餐|吃飯|吃饭|上課|上课|面試|面试|出差|報告|报告|約會|约会|生日|旅行|旅遊|旅游|運動|运动|健身|考試|考试|看牙|剪頭髮|剪头发|拜訪|拜访|簡報|简报|研習|研习|訓練|训练|會勘|会勘|查核|稽核|審查|审查|截止|繳費|缴费|交件|值班|聚會|聚会|讀書會|读书会|演講|演讲|活動|活动)/,
  timeNow: /(現在|现在)?(幾點|几点|時間|时间)(了|呢)?$|現在幾點|现在几点|現在時間|现在时间/,
  dateToday: /(今天|今日)(是)?(幾號|几号|星期幾|星期几|禮拜幾|礼拜几|週幾|周几|日期|幾月幾號|几月几号)|幾月幾號|几月几号|今天是哪天/,
  residents: /(居民|獨角獸|青蛙|天鵝|小龍|海龜|螃蟹|海豚|鸚鵡|小精靈|麋鹿|哈士奇|企鵝|狐狸|綿羊|绵羊|羊|兔子|小蛇|蛇|小鳥|小鸟|鳥|鸟|蝴蝶|動物|动物|幾隻|几只|大家)/,
  planet: /(星球|火山|玫瑰|路燈|路灯|流星|樹苗|树苗|猴麵包樹|猴面包树|宇宙|星星)/,
  self: /(你是誰|妳是誰|你是谁|妳是谁|自我介紹|自我介绍|你叫什麼|妳叫什麼|你叫什么|你的名字|妳的名字|介紹一下你|介绍一下你)/,
  greet: /^(哈[嘍咯摞囉啰摩]|hello|Hello)?[,，\s]*(你好|妳好|您好)|^(你好|妳好|您好|哈囉|哈啰|哈嘍|哈咯|嗨|嘿|早安|午安|晚安|安安|hello|hi|hey|小公主)(呀|啊|喔|呦)?$|^(你好|妳好|哈囉|嗨|早安|午安|晚安)/,
  thanks: /(謝謝|谢谢|感謝|感谢|多謝|多谢|thank)/,
  bye: /(再見|再见|掰掰|拜拜|bye|晚安囉|先這樣|先这样)/,
  help: /(你會什麼|妳會什麼|你会什么|會做什麼|会做什么|會些什麼|能做什麼|能做什么|可以做什麼|可以做什么|怎麼用|怎么用|幫助|帮助|說明|说明|功能|教我)/,
  unmute: /(取消靜音|取消静音|解除靜音|解除静音|可以說話|可以说话|恢復聲音|恢复声音|打開聲音|打开声音)/,
  mute: /(靜音|静音|不要說話|不要说话|安靜|安静|閉嘴|闭嘴|小聲一點|小声一点|關掉聲音|关掉声音)/,
  dndOff: /(取消勿擾|取消勿扰|關閉勿擾|关闭勿扰|解除勿擾|解除勿扰)/,
  dndOn: /(勿擾|勿扰|不要打擾|不要打扰|別吵|别吵|專心|专心)/,
  feeling: /(你好嗎|妳好嗎|你好吗|今天好嗎|最近好嗎|還好嗎|过得|過得(好|如何|怎麼樣|怎样)|心情|開心嗎|开心吗|累不累|無聊|无聊|難過|难过|好累|好煩|好烦|壓力|压力)/,
  // 跟她分享心情或今天發生的事（「我今天過得不太好」「被老闆罵了」「明天要放假好開心」）：是聊天，不是要記行程
  share: /(過得|过得|心情|好累|很累|累死|累了|好忙|很忙|忙死|好多事|工作好多|開心|开心|高興|高兴|快樂|快乐|難過|难过|傷心|伤心|生氣|生气|好氣|煩|烦|緊張|紧张|害怕|擔心|担心|焦慮|焦虑|無聊|无聊|孤單|寂寞|想哭|好冷|好熱|好餓|好睏|好想睡|不想|好想|被.{0,8}(罵|骂|念|唸|兇|凶|誇|夸|稱讚|称赞)|吃了|喝了|看了|玩了|去了|做完|開完|开完|忙完|好看|好吃|好玩|不錯|不错|不好|很好|還好|还好|超棒|糟糕|倒楣|倒霉|順利|顺利|加班到)/,
  joke: /(笑話|笑话|講個故事|讲个故事|說個故事|说个故事|好玩的)/,
  // 長期記憶：只有使用者明確要求才寫入
  memAdd: /^(?:請|请|小公主)?(?:你)?(?:幫我)?(?:要)?(?:記住|记住|記得|记得|牢記|牢记)(?!嗎|吗|什麼|什么|我|哪些)[，,：:\s]*(.{2,200})$/,
  memNote: /^(?:請|请|小公主)?(?:你)?(?:幫我|帮我)?(?:要)?(?:記下|记下|記一下|记一下|記錄|记录|記|记)(?:一下|下來|下来)?[，,：:\s]*(.{2,200})$/,
  personal: /(喜歡|喜欢|不喜歡|不喜欢|討厭|讨厌|最愛|最爱|愛吃|爱吃|愛喝|爱喝|不吃|不喝|不敢|怕|過敏|过敏|習慣|习惯|口味|偏好|生日是|生日在|紀念日是|纪念日是|名字是|叫做|血型|星座|興趣|兴趣|嗜好)/,
  memAddMe: /^(?:請|请|小公主)?(?:你)?(?:幫我)?(?:要)?(?:記住|记住|記得|记得)[，,：:\s]*(我.{2,200})$/,
  memQuery: /(你|妳)(還|还)?(記得|记得)(什麼|什么|哪些|我|關於|关于)|關於我你知道|关于我你知道|我(喜歡|喜欢|愛|爱|討厭|讨厌)什麼|我(喜歡|喜欢|愛|爱|討厭|讨厌)什么|你(知道|記得|记得)我的/,
  memForget: /^(?:請|请|小公主)?(?:你)?(?:幫我)?(?:把)?(.*?)(?:忘記|忘记|忘掉|不要記得|不要记得|別記|别记|刪掉這個記憶|删掉这个记忆)(.*)$/,
  praise: /(好可愛|好可爱|好漂亮|好棒|真棒|好厲害|好厉害|喜歡你|喜欢你|愛你|爱你)/,
  weather: /(天氣|天气|下雨|氣溫|气温|颱風|台风|新聞|新闻|股票|匯率|汇率)/
};
// 去掉日期、時間與指令字，剩下的當作行程標題
const FILLER = /(請|请|幫我|帮我|麻煩|麻烦|小公主|可以|一下|我|要|想|去|有個|有个|一個|一个|行程|事情|提醒|記得|记得|新增|加入|加個|加一個|加上|安排|記下|记下|記錄|记录|記一下|记一下|幫忙|帮忙|預約|预约|登記|登记|建立|寫下|写下|的時候|的时候|那天|當天|当天|的|在|是|喔|啊|吧|呢|嗎|吗|，|,)/g;
export function extractTitle(s, parts) {
  let t = s;
  for (const p of parts) if (p) t = t.replace(p, ' ');
  t = t.replace(/(上午|下午|中午|晚上|早上|凌晨|傍晚|整天)/g, ' ').replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(要|去|來|来|和|跟|把|將|将)\s*/, '').trim();
  return t.slice(0, 40);
}

// 找出「新的日期／時間」從哪裡開始：前面要留下非空的行程名稱，中間隔一到兩個字（動詞）
function baSplit(s, now) {
  for (let k = 3; k < s.length; k++) {
    const tail = s.slice(k);
    const nd = parseDate(tail, now), nt = parseTime(tail);
    const startsWhen = (nd?.match && tail.startsWith(nd.match) && nd.date) || (nt?.match && tail.startsWith(nt.match) && nt.time);
    if (!startsWhen) continue;
    for (const verbLen of [2, 1]) {
      const before = s.slice(1, k - verbLen), verb = s.slice(k - verbLen, k);
      if (!before || /[0-9一二三四五六七八九十點点號号月日天週周]/.test(verb)) continue;
      const od = parseDate(before, now);
      const title = extractTitle(before, [od?.match, parseTime(before)?.match]);
      if (!title) continue;
      return { title, date: od?.date || null, newDate: nd?.date || null, newTime: nt?.time || null };
    }
  }
  return null;
}

/* 本機語音辨識（小型模型）常把指令詞聽成同音或近音字。只用在語音輸入，而且只在上下文吻合時修正，打字的內容不改。 */
const WHEN = '(?=(下|上|這|本|明|後|今|大後|禮拜|星期|週|周|早上|上午|中午|下午|晚上|[0-9]|[一二兩三四五六七八九十]+(月|號|日|點|天)))';
const ASR_FIX = [
  [new RegExp('改(道|造|到了)' + WHEN, 'g'), '改到'],
  [new RegExp('(引導|眼罩|言道|嚴到)' + WHEN, 'g'), '延到'],
  [new RegExp('(?<=[把將].{1,12})(一道|依照|移到了)' + WHEN, 'g'), '移到'],
  [/(?<=(什麼|沒有|哪些|看看|查|的))形成(?!了)/g, '行程'],
  [/形成(?=(有哪些|有什麼|嗎|表))/g, '行程'],
  [/^現在(季節|級別|即便|幾典)(了)?$/g, '現在幾點'],
  [/^(開啟|打開|關閉)(儘早|盡早|敬仰|警報)模式$/g, '$1勿擾模式'],
  [/^(白白|拜白)$/g, '掰掰'],
  [/幾(句|機|脊)(?=(狐狸|兔子|綿羊|小鳥|蝴蝶))/g, '幾隻'],
];
export function correctAsr(text) {
  let s = String(text || '');
  for (const [from, to] of ASR_FIX) s = s.replace(from, to);
  return s;
}

/* ---------------- 批次行程 ----------------
   「星期一至星期四去縣政府查核」「星期一、二、四、五都要去醫院」
   「星期一早上去台北開會，下午回辦公室」「星期一去宜蘭開會，星期二去公所查核，星期四要回診」
   回傳 { events:[{date,time,title,timeAssumed?}], notes:[] }；只辨識出一個行程時回傳 null（交給一般新增）。 */
const DAYCH = '[一二三四五六日天七1-7]';
const NOT_UNIT = '(?![0-9點点時时號号月日十分半])';
const WD_RANGE = `\\s*(?:至|到|~|～|-|—|－)\\s*(下(?:個|个)?)?${WK}?(${DAYCH})${NOT_UNIT}`;
const WD_LIST = `(?:\\s*(?:，|和|跟|及|與|与|以及|還有|还有)?\\s*${WK}?${DAYCH}${NOT_UNIT})`;
const WD_EXPR = new RegExp(`(下下|下|这|這|本|上)?(?:個|个)?${WK}(${DAYCH})${NOT_UNIT}(?:${WD_RANGE}|(${WD_LIST}*))`, 'g');
const PERIOD_DEFAULT = [[/早上|上午|早晨|清晨/, '09:00'], [/中午/, '12:00'], [/下午|午後|午后/, '14:00'], [/傍晚/, '17:30'], [/晚上|晚間|晚间/, '19:00']];
const cleanBatchTitle = t => t.replace(/^(?:要到|到)(?=.{3,})/, '').replace(/^(和|跟|及|與|与|都|也|還|还|再|就|則|则|各|每天|每一天)+\s*/, '').replace(/\s*(都|也|和|跟|每天)$/, '').trim();
const monFirst = wd => (wd + 6) % 7;   // 週一 = 0 … 週日 = 6；7 以上是下一週
// m = [全文, 前綴, 第一天, 範圍尾端的「下」, 範圍尾端, 列舉]
function weekdayDays(m) {
  const a = monFirst(WEEKDAY[m[2]]);
  if (m[4] != null) {                    // 範圍：一至四；週五到（下）週一會跨週
    const b = monFirst(WEEKDAY[m[4]]), end = m[3] || b < a ? b + 7 : b, days = [];
    for (let k = a; k <= end; k++) days.push(k);
    return days;
  }
  const days = [a];
  for (const x of (m[5] || '').matchAll(new RegExp(`(${DAYCH})${NOT_UNIT}`, 'g'))) { const k = monFirst(WEEKDAY[x[1]]); if (!days.includes(k)) days.push(k); }
  return days.sort((x, y) => x - y);
}
function weekDates(pre, days, now, nextIfPast) {
  let monday = mondayOf(startOfDay(now));
  if (pre === '下下') monday = addDays(monday, 14);
  else if (pre === '下') monday = addDays(monday, 7);
  else if (pre === '上') monday = addDays(monday, -7);
  else if (!pre && nextIfPast) monday = addDays(monday, 7);
  return days.map(k => ymd(addDays(monday, k)));
}
// 相對日（長的寫在前面，「大後天」不能被當成「後天」）
const REL_DAYS = [[/^(今明兩天|今明两天|今明天)$/, [0, 1]], [/^(明後兩天|明后两天|明後天|明后天)$/, [1, 2]], [/^(大後天|大后天)$/, [3]], [/^(後天|后天)$/, [2]],
  [/^(明天|明日)$/, [1]], [/^(今天|今日)$/, [0]], [/^(大前天)$/, [-3]], [/^(前天)$/, [-2]], [/^(昨天|昨日)$/, [-1]]];
const CNUM = '[0-9]{1,2}|[一二三四五六七八九十]{1,3}';
const ABS_EXPR = new RegExp(`(?:(?:今年|明年|[0-9]{2,4}年))?(?:${CNUM})月(?:${CNUM})(?:日|號|号)?|(?<![0-9/])[0-9]{1,2}/[0-9]{1,2}(?![0-9/])|(?<![月0-9一二三四五六七八九十])(?:${CNUM})(?:號|号)`, 'g');
const REL_EXPR = /今明兩天|今明两天|今明天|明後兩天|明后两天|明後天|明后天|大後天|大后天|大前天|後天|后天|明天|明日|今天|今日|前天|昨天|昨日/g;
export function parseBatch(rawText, now = new Date()) {
  let s = normalize(rawText).replace(/^(請你|请你|請|请|幫我|帮我|麻煩你|麻烦你|麻煩|麻烦|小公主|我)+/, '');
  // 1. 把每個「星期X…」換成記號
  const found = [];
  s = s.replace(WD_EXPR, (...m) => { found.push({ pre: m[1] || '', days: weekdayDays(m) }); return `§${found.length - 1}§`; });
  // 「今天、明天、大後天」「今明兩天」「明後天」：每個相對日各自換成記號
  const today0 = startOfDay(now);
  s = s.replace(REL_EXPR, w => { found.push({ fixed: REL_DAYS.find(([re]) => re.test(w))[1].map(n => ymd(addDays(today0, n))) }); return `§${found.length - 1}§`; });
  // 「12月16號…，12月17號…」「12/16、12/18」「16號…17號…」：每個明確日期也各自換成記號
  s = s.replace(ABS_EXPR, w => { const d = parseDate(w, now); if (!d?.date) return w; found.push({ fixed: [d.date] }); return `§${found.length - 1}§`; });
  if (!found.length) return null;
  // 同一句裡沒說哪一週的星期幾視為同一週：最早的那天已經過了，就整組排到下週（當天算這週）
  const plainDays = found.filter(f => !f.fixed && !f.pre).map(f => f.days[0]);
  const nextIfPast = plainDays.length > 0 && Math.min(...plainDays) < monFirst(now.getDay());
  const groups = found.map(f => f.fixed || weekDates(f.pre, f.days, now, nextIfPast));
  // 2. 斷成一段一段：逗號、分號、「然後」，或是新的星期／時段開頭（語音輸入沒有標點）
  const pieces = s.split(/[，;；]|然後|然后|接著|接着|再來|再来/).map(x => x.trim()).filter(Boolean);
  const segs = [];
  const SPLIT_AT = /§\d+§|早上|上午|中午|下午|傍晚|晚上/g;
  for (const piece of pieces) {
    let start = 0, x;
    SPLIT_AT.lastIndex = 0;
    while ((x = SPLIT_AT.exec(piece))) {
      if (x.index <= start) continue;
      const chunk = piece.slice(start, x.index), plain = chunk.replace(/§\d+§/g, ' ');
      const tm = parseTime(plain);
      const hasTitle = cleanBatchTitle(extractTitle(plain, [tm?.match])).length >= 2;
      if (hasTitle || (x[0].startsWith('§') && tm?.time)) { segs.push(chunk); start = x.index; }
    }
    segs.push(piece.slice(start));
  }
  // 3. 每段：日期（沒有就沿用上一段）、時間、標題（沒有就用下一段的）
  const parsed = [];
  let lastDates = null;
  for (const seg of segs) {
    const g = [...seg.matchAll(/§(\d+)§/g)].flatMap(x => groups[Number(x[1])]);
    const plain = seg.replace(/§\d+§/g, ' ');
    let dates = g.length ? g : null;
    const od = dates ? null : parseDate(plain, now);
    if (!dates && od?.date) dates = [od.date];
    if (!dates) dates = lastDates;
    if (!dates) return null;
    lastDates = dates;
    const t = parseTime(plain);
    if (t?.error) return null;
    let time = t?.time || '', assumed = false;
    if (!time) for (const [re, hm] of PERIOD_DEFAULT) if (re.test(plain)) { time = hm; assumed = true; break; }
    const title = cleanBatchTitle(extractTitle(plain, [od?.match, t?.match]));
    parsed.push({ dates, time, assumed, pm: t?.assumed === 'pm', title: title.length >= 2 ? title : '' });
  }
  for (let i = parsed.length - 2; i >= 0; i--) if (!parsed[i].title) parsed[i].title = parsed[i + 1].title;
  const events = [], notes = new Set();
  for (const p of parsed) {
    if (!p.title) continue;
    if (p.assumed) notes.add('period');
    if (p.pm) notes.add('pm');
    for (const date of p.dates) if (!events.some(e => e.date === date && e.time === p.time && e.title === p.title))
      events.push({ date, time: p.time, title: p.title, ...(p.assumed ? { timeAssumed: true } : {}) });
  }
  if (events.length > 31) return { events: [], tooMany: true };
  if (events.length < 2) return null;
  events.sort((a, b) => (a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00')));
  return { events, notes: [...notes] };
}

/* ---------------- 批次取消＋登記 ----------------
   「取消明天的縣政府查核，改登記大後天的縣政府查核」「取消今天、明天的查核」「刪除週一和週三的會議，新增週五開會」
   回傳 { ops:[{ op:'delete', dates:[], time, title } | { op:'add', events:[{date,time,title}] }] }；
   只有單一取消（一天）時回傳 null，交給原本的取消流程。 */
const DEL_WORDS = /(取消|刪除|删除|刪掉|删掉|移除|拿掉|去掉)/g;
const ADD_WORDS = /(登記|登记|新增|加入|記下|记下|預約|预约|安排)/;
// 一段文字裡的日期（星期幾、今天明天…、或一般日期），回傳日期與剩下的文字
function datesIn(text, now) {
  const found = [];
  let s = text.replace(WD_EXPR, (...m) => { found.push({ pre: m[1] || '', days: weekdayDays(m) }); return ' '; });
  const today0 = startOfDay(now);
  s = s.replace(REL_EXPR, w => { found.push({ fixed: REL_DAYS.find(([re]) => re.test(w))[1].map(n => ymd(addDays(today0, n))) }); return ' '; });
  s = s.replace(ABS_EXPR, w => { const d = parseDate(w, now); if (!d?.date) return w; found.push({ fixed: [d.date] }); return ' '; });
  const plainDays = found.filter(f => !f.fixed && !f.pre).map(f => f.days[0]);
  const nextIfPast = plainDays.length > 0 && Math.min(...plainDays) < monFirst(now.getDay());
  let dates = found.flatMap(f => f.fixed || weekDates(f.pre, f.days, now, nextIfPast));
  if (!dates.length) { const d = parseDate(s, now); if (d?.date) { dates = [d.date]; s = s.replace(d.match, ' '); } }
  return { dates: [...new Set(dates)].sort(), rest: s };
}
// 「這個行程」「那些」：指剛剛列出來或剛剛談到的行程
export const REFER = /(剛剛那個|刚刚那个|剛剛的|刚刚的|上面的|這幾個|这几个|這些|这些|那些|這個|这个|那個|那个|它們|它们|它)/g;
const MOVE_WORDS = /(改到|改成|改為|改为|延到|延後到|延后到|延期到|移到|挪到|換到|换到|調到|调到|改期到|改在)/;
const GARBAGE_TITLE = /改到|改成|取消|刪除|删除|登記|登记|延到|移到/;
export function parseOps(rawText, now = new Date()) {
  let s = normalize(rawText).replace(/^(請你|请你|請|请|幫我|帮我|麻煩你|麻烦你|麻煩|麻烦|小公主)+/, '');
  if (!s.match(DEL_WORDS)) return null;
  s = s.replace(/改成登記|改成登记|改登記|改登记|改記|改记|再登記|再登记|另外登記|另外登记|改排|改約|改约/g, '登記');
  const parts = s.split(/[，;；]|然後|然后|並且|并且|另外|接著|接着|再來|再来/).map(x => x.trim()).filter(Boolean)
    .flatMap(p => p.split(/(?=登記|登记|新增|取消|刪除|删除|刪掉|删掉|移除|改到|改成|改為|改为|延到|延後到|延后到|延期到|移到|挪到|換到|换到|調到|调到|改期到|改在)/).map(x => x.trim()).filter(Boolean));
  const ops = [];
  for (const part of parts) {
    const isDel = !!part.match(DEL_WORDS), isMove = !isDel && MOVE_WORDS.test(part), isAdd = !isDel && !isMove && ADD_WORDS.test(part);
    const refers = !!part.match(REFER);
    const { dates, rest } = datesIn(part.replace(DEL_WORDS, ' ').replace(ADD_WORDS, ' ').replace(MOVE_WORDS, ' ').replace(REFER, ' '), now);
    const t = parseTime(rest);
    const title = cleanBatchTitle(extractTitle(rest, [t?.match]).replace(/^(把|將|将)\s*/, '').replace(/(所有|全部)/g, '').replace(/\s*(都|也|了)$/, '').trim());
    if (GARBAGE_TITLE.test(title)) return null;
    const prev = ops[ops.length - 1];
    if (isMove) {
      // 改到後天改到大後天：以最後說的為準（自己更正）
      const to = { date: dates[dates.length - 1] || null, time: t?.time || null };
      if (!to.date && !to.time) return null;
      if (prev && prev.op === 'move') prev.to = to; else ops.push({ op: 'move', to });
      continue;
    }
    // 沒有動詞的一段接在上一段後面：「取消今天，明天的查核」
    if (!isDel && !isAdd && prev) {
      if (prev.op === 'delete') { prev.dates = [...new Set([...prev.dates, ...dates])].sort(); prev.title = prev.title || title; prev.time = prev.time || t?.time || ''; prev.refers = prev.refers || refers; }
      else if (prev.op === 'add') prev.parts.push({ dates, time: t?.time || '', title });
      else if (prev.op === 'move' && dates.length) prev.to.date = dates[dates.length - 1];
      continue;
    }
    if (!isDel && !isAdd) return null;
    if (isDel) ops.push({ op: 'delete', dates, time: t?.time || '', title, refers });
    else ops.push({ op: 'add', parts: [{ dates, time: t?.time || '', title }] });
  }
  // 「取消…，改到…」：取消的那些行程改到新的日期（等於修改日期）
  const merged = [];
  for (const o of ops) {
    const prev = merged[merged.length - 1];
    if (o.op === 'move') { if (!prev || prev.op !== 'delete') return null; merged[merged.length - 1] = { op: 'move', from: prev, to: o.to }; continue; }
    merged.push(o);
  }
  // 標題沒說的：取消的用後面的、登記的用前面取消的（「取消明天的查核，改登記大後天」）
  const src = o => o.op === 'move' ? o.from : o;
  const delTitle = merged.map(src).find(o => o.dates && o.title && o.op !== 'add')?.title || '';
  for (const o of merged.map(src)) if (o.op === 'delete' && !o.title && !o.refers) o.title = merged.map(src).find(x => x !== o && x.op === 'delete' && x.title)?.title || '';
  const out = [];
  for (const o of merged) {
    if (o.op !== 'add') { const f = src(o); if (!f.dates.length && !f.refers) return null; out.push(o); continue; }
    const events = [];
    for (const p of o.parts) {
      const title = p.title || delTitle;
      if (!p.dates.length || !title) return null;
      for (const date of p.dates) events.push({ date, time: p.time, title });
    }
    out.push({ op: 'add', events });
  }
  const dels = out.filter(o => o.op !== 'add');
  if (!dels.length) return null;
  // 單一取消（一天、沒有要改到別天）交給原本的取消流程
  if (out.length === 1 && out[0].op === 'delete' && out[0].dates.length < 2) return null;
  return { ops: out };
}

/* ---------------- 喜歡被關心的時段 ----------------
   「早上、中午、晚上」「早中晚」「早上 8 點到 10 點之間問候 2 次」「下午兩點到四點和晚上」
   回傳 [{ from:'HH:MM', to:'HH:MM', times }]（依時間排序）；聽不出時段回傳 null */
const CARE_PERIODS = [[/早上|早晨|上午|一早|起床/, '08:00', '10:00'], [/中午|午餐|午休/, '12:00', '13:30'], [/下午/, '14:00', '17:00'],
  [/傍晚|下班/, '17:00', '19:00'], [/晚上|晚餐|晚間|晚间/, '19:00', '21:30'], [/睡前|睡覺前|睡觉前/, '22:00', '23:00']];
const PERIOD_WORD = '(?:早上|上午|中午|下午|傍晚|晚上)';
export function parseCareSlots(text) {
  let s = normalize(text).replace(/早中晚/g, '早上，中午，晚上');
  const slots = [];
  const timesIn = t => { const m = t.match(new RegExp(`(${NUM})(?:次|遍)`)); const n = m ? cnNumber(m[1]) : 1; return Math.max(1, Math.min(6, n || 1)); };
  // 1. 明確的區間：早上 8 點到 10 點（之間問候 2 次）
  const RANGE = new RegExp(`(${PERIOD_WORD}?\\s*${NUM}(?:點|点|時|时)(?:半|${NUM}分?)?)\\s*(?:到|至|~|～|-|—)\\s*(${PERIOD_WORD}?\\s*${NUM}(?:點|点|時|时)(?:半|${NUM}分?)?)((?:(?!和|跟|還有|还有|以及)[^，;；])*)`, 'g');
  s = s.replace(RANGE, (all, a, b, rest) => {
    const pa = parseTime(a), period = a.match(new RegExp(PERIOD_WORD))?.[0] || '';
    const pb = parseTime(new RegExp(PERIOD_WORD).test(b) ? b : period + b);
    if (pa?.time && pb?.time && pa.time < pb.time) slots.push({ from: pa.time, to: pb.time, times: timesIn(rest) });
    return '，';
  });
  // 2. 時段名稱：早上、中午、晚上……（同一段裡有「2 次」就照次數）
  for (const clause of s.split(/[，;；、]|和|跟|還有|还有|以及/)) {
    for (const [re, from, to] of CARE_PERIODS) if (re.test(clause) && !slots.some(x => x.from === from)) slots.push({ from, to, times: timesIn(clause) });
  }
  if (!slots.length) return null;
  return slots.sort((x, y) => x.from.localeCompare(y.from)).slice(0, 6);
}
export function describeCareSlots(slots) {
  return slots.map(x => `${describeTime(x.from)}～${describeTime(x.to).replace(/^(上午|下午|中午|晚上|凌晨) /, (m, p) => describeTime(x.from).startsWith(p) ? '' : m)}${x.times > 1 ? ` 問候 ${x.times} 次` : ''}`).join('、');
}

/* classify(text, { now, pending }) → { intent, date?, range?, time?, title?, issues:[], text } */
export function classify(rawText, ctx = {}) {
  const now = ctx.now || new Date();
  const s = normalize(rawText);
  const out = { text: s, intent: 'unknown', issues: [] };
  if (!s) { out.intent = 'empty'; return out; }
  if (ctx.pending) {
    if (RX.confirmYes.test(s)) { out.intent = 'confirm_yes'; return out; }
    if (RX.confirmNo.test(s)) { out.intent = 'confirm_no'; return out; }
  }
  const d = parseDate(s, now), t = parseTime(s);
  if (d?.error) out.issues.push(d.error);
  if (t?.error) out.issues.push(t.error);
  if (d?.date) out.date = d.date;
  if (d?.range) out.range = d.range;
  if (d?.options) out.options = d.options;
  if (t?.time) { out.time = t.time; if (t.assumed) out.timeAssumed = t.assumed; }
  if (d?.assumedYear) out.yearAssumed = true;
  const datePart = d?.match, timePart = t?.match;

  // 每天固定時間的例行事（「每天晚上9點要吃藥」）：存成長期記憶，小公主每天時間到會問；不是登記今天一筆行程
  if (/每天|每日|每晚|每早|天天/.test(s) && t?.time && !d?.date && !/累|煩|烦|開心|开心|難過|难过|想睡|無聊|无聊|心情|好餓|好饿|好想|討厭|讨厌|喜歡|喜欢/.test(s) && !/行程|行事曆|行事历|提醒我.*(明天|今天|下週|下周)/.test(s) && !RX.memQuery.test(s)) {
    out.intent = 'memory_add';
    out.memText = s.replace(/^(?:請|请|小公主)?[，,\s]*(?:你)?(?:幫我|帮我)?(?:記住|记住|記得|记得|記下|记下|記一下|记一下)?[，,：:\s]*/, '').replace(/[。！!～~]+$/, '');
    out.routine = true; return out;
  }
  // 記憶指令（「記住明天三點開會」這種有日期時間的還是行程）
  const memAdd = s.match(RX.memAddMe) || s.match(RX.memAdd);
  if (memAdd && !(t?.time) && !(d?.date && !/生日|紀念日|纪念日|週年|周年/.test(s)) && !RX.memQuery.test(s)) { out.intent = 'memory_add'; out.memText = memAdd[1].replace(/[。！!～~]+$/, ''); return out; }
  // 「記下／幫我記一下」後面接的是喜好或個人資料（不是哪天要做的事）：存進長期記憶，不是登記行程
  const memNote = s.match(RX.memNote);
  if (memNote && RX.personal.test(memNote[1]) && !(t?.time) && !(d?.date && !/生日|紀念日|纪念日|週年|周年/.test(s)) && !RX.memQuery.test(s)) {
    out.intent = 'memory_add'; out.memText = memNote[1].replace(/[。！!～~]+$/, ''); return out;
  }
  if (RX.memQuery.test(s)) { out.intent = 'memory_query'; out.memText = s; return out; }
  const memForget = s.match(RX.memForget);
  if (memForget && !/行程|會議|会议|聚餐|開會|开会/.test(s)) { out.intent = 'memory_forget'; out.memText = (memForget[1] + ' ' + memForget[2]).trim(); return out; }
  // 「以後早上和晚上關心我」「改成中午問候我」：設定喜歡被關心的時段（「提醒我」是行程，不算）
  if (/(關心|关心|問候|问候)我|來找我|来找我|找我聊天|被關心|被关心|被問候/.test(s) && !RX.addVerb.test(s)) {
    const slots = parseCareSlots(s);
    if (slots) { out.intent = 'care_times'; out.slots = slots; return out; }
  }
  if (RX.unmute.test(s)) { out.intent = 'unmute'; return out; }
  if (RX.dndOff.test(s)) { out.intent = 'dnd_off'; return out; }
  if (RX.mute.test(s)) { out.intent = 'mute'; return out; }
  if (RX.dndOn.test(s)) { out.intent = 'dnd_on'; return out; }
  // 一句話裡有好幾天要取消，或是取消之後又要登記：一次列出、一次確認
  if (s.match(DEL_WORDS) && !RX.memForget.test(s)) {
    const ops = parseOps(rawText, now);
    if (ops) { out.intent = 'calendar_batch'; out.ops = ops.ops; return out; }
  }
  if (RX.update.test(s)) {
    out.intent = 'calendar_update';
    // 「把 X 改到 Y」：改到後面的日期時間是新值，前面是要找的行程
    const um = s.match(RX.update);
    const before = s.slice(0, um.index), after = s.slice(um.index + um[0].length);
    const nd = parseDate(after || '', now), nt = parseTime(after || '');
    out.newDate = nd?.date || null; out.newTime = nt?.time || null;
    if (nd?.error) out.issues.push(nd.error);
    const od = parseDate(before || '', now);
    out.date = od?.date || null;
    out.refers = !!before.match(REFER);
    out.title = extractTitle(before.replace(/^(把|將|将)/, '').replace(REFER, ' ').replace(/(所有|全部)/g, ''), [od?.match, parseTime(before || '')?.match]);
    // 「改到後天改到大後天」：以最後說的為準
    const lastTo = after.split(RX.update).pop();
    if (lastTo && lastTo !== after) { const ld = parseDate(lastTo, now), lt = parseTime(lastTo); if (ld?.date) out.newDate = ld.date; if (lt?.time) out.newTime = lt.time; }
    return out;
  }
  // 「把〈行程〉〈動詞〉〈新時間〉」句型：語音辨識常把「改到／延到」聽成同音或近音字（改道、引導…），
  // 所以不靠動詞本身，而是看句型：把＋行程名稱＋一兩個字＋新的日期或時間。
  const baS = s.replace(/^(請你|请你|請|请|幫我|帮我|麻煩你|麻烦你|麻煩|麻烦|小公主)+/, '');
  const baM = /^(把|將|将)/.test(baS) && !RX.addVerb.test(s) && !RX.delete.test(s) && !RX.query.test(s) ? baSplit(baS, now) : null;
  if (baM) {
    out.intent = 'calendar_update';
    out.newDate = baM.newDate; out.newTime = baM.newTime;
    out.date = baM.date; out.title = baM.title;
    return out;
  }
  if (RX.delete.test(s)) {
    out.intent = 'calendar_delete';
    out.refers = !!s.match(REFER);
    out.title = extractTitle(s.replace(RX.delete, ' ').replace(/^(把|將|将)/, '').replace(REFER, ' ').replace(/(所有|全部)/g, ''), [datePart, timePart]);
    return out;
  }
  const hasWhen = !!(out.date || out.time || d?.error || t?.error || /今明|明後|明后/.test(s));   // 「今明兩天」「明後天」也算有日期
  const explicitAdd = RX.addVerb.test(s);
  if (!explicitAdd && RX.weather.test(s)) { out.intent = 'outside_info'; return out; }
  // 「星球上有哪些動物」這類問居民／星球的句子沒有日期，不是查行程
  if (!hasWhen && !/行程|行事曆|行事历|安排|會議|会议/.test(s) && (RX.residents.test(s) || RX.planet.test(s))) {
    out.intent = RX.residents.test(s) ? 'residents' : 'planet'; return out;
  }
  // 「你今天好嗎」是問候心情，不是查今天的行程
  if (!explicitAdd && RX.feeling.test(s) && !/行程|行事曆|行事历|安排|會議|会议|開會|开会|有空|忙/.test(s)) { out.intent = 'feeling'; return out; }
  // 分享心情或今天的事：沒說「幫我登記／記下」就當聊天（要記行程時她會再問）
  if (!explicitAdd && !RX.add.test(s) && RX.share.test(s) && !RX.query.test(s) && !/行程|行事曆|行事历/.test(s)) { out.intent = 'feeling'; out.share = true; return out; }
  const isQuery = RX.query.test(s) && !explicitAdd;
  if (isQuery || (out.range && !explicitAdd)) {
    out.intent = 'calendar_query';
    out.weakQuery = !/行程|行事曆|行事历|安排|會議|会议|開會|开会|有空|空嗎|空吗|忙|什麼事|什么事/.test(s);   // 沒有明講行程（雲端模式下可能只是聊天）
    return out;
  }
  const question = /(嗎|吗|呢|如何|怎麼樣|怎么样|是不是|有沒有)$/.test(s);
  // 聊天話題（心情、稱讚、故事、道謝…）帶到「今天」也不是要新增行程
  const otherTopic = RX.planet.test(s) || RX.residents.test(s) || RX.timeNow.test(s) || RX.dateToday.test(s) ||
    RX.feeling.test(s) || RX.praise.test(s) || RX.joke.test(s) || RX.thanks.test(s) || RX.self.test(s) || RX.help.test(s);
  const loose = hasWhen && !question && !otherTopic && extractTitle(s, [datePart, timePart]).length >= 2;
  const whenOnly = out.date && out.time && !question && !extractTitle(s, [datePart, timePart]);   // 只說了日期時間：要新增，再補問標題
  if (explicitAdd || RX.add.test(s) || (hasWhen && RX.eventNoun.test(s) && !question) || loose || whenOnly) {
    // 一句話裡有好幾天或好幾個行程：一次列出來、一次確認
    const batch = question ? null : parseBatch(rawText, now);
    if (batch?.tooMany) { out.intent = 'calendar_add_batch'; out.events = []; out.tooMany = true; return out; }
    if (batch) { out.intent = 'calendar_add_batch'; out.events = batch.events; out.notes = batch.notes; return out; }
    out.intent = 'calendar_add';
    out.looseAdd = !explicitAdd && !RX.add.test(s) && !RX.eventNoun.test(s) && !whenOnly;   // 只靠「有日期＋其他字」判斷
    out.title = extractTitle(s, [datePart, timePart]);
    return out;
  }
  if (RX.timeNow.test(s)) { out.intent = 'time_now'; return out; }
  if (RX.dateToday.test(s)) { out.intent = 'date_today'; return out; }
  if (RX.self.test(s)) { out.intent = 'self_intro'; return out; }
  if (RX.help.test(s)) { out.intent = 'help'; return out; }
  if (RX.thanks.test(s)) { out.intent = 'thanks'; return out; }
  if (RX.bye.test(s)) { out.intent = 'bye'; return out; }
  if (RX.feeling.test(s)) { out.intent = 'feeling'; return out; }
  if (RX.joke.test(s)) { out.intent = 'story'; return out; }
  if (RX.praise.test(s)) { out.intent = 'praise'; return out; }
  if (RX.weather.test(s)) { out.intent = 'outside_info'; return out; }
  if (RX.residents.test(s)) { out.intent = 'residents'; return out; }
  if (RX.planet.test(s)) { out.intent = 'planet'; return out; }
  if (RX.greet.test(s)) { out.intent = 'greet'; return out; }
  if (out.date && !RX.add.test(s)) { out.intent = 'calendar_query'; return out; }
  return out;
}
