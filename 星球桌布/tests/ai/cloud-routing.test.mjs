// 開啟 Groq 時的分流：閒聊、天氣、新聞交給雲端；行事曆一律留在本機，行事曆內容不放進雲端上下文。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrincessAI, goesToCloud, cleanReply } from '../../ai/princess-ai.js';
import { classify } from '../../ai/local-intent.js';

const NOW = new Date(2026, 10, 27, 10, 0);
const route = t => goesToCloud(classify(t, { now: NOW }), t);

test('這些話交給雲端', () => {
  for (const t of ['今天天氣如何', '台北明天會下雨嗎', '今天有什麼新聞', '陪我聊聊天', '我今天心情不好', '週末有什麼推薦的景點', '台積電今天股價多少',
                   '推薦台南好吃的羊肉爐', '怎麼取消手機訂閱', '你覺得貓咪可愛嗎', '明天要不要帶傘', '教我煮蛋炒飯', '你好']) assert.equal(route(t), true, t);
});
test('行事曆與本機事項不交給雲端', () => {
  for (const t of ['明天有什麼行程', '下週的行程有哪些', '禮拜一有空嗎', '下週一下午兩點開會', '幫我記下禮拜五晚上七點聚餐', '後天上午十點半面試',
                   '把明天的會議改到後天下午三點', '取消明天的聚餐', '現在幾點', '今天幾月幾號', '星球上有幾隻狐狸', '請你安靜一下', '開啟勿擾模式',
                   '你會做什麼', '明天有什麼事', '十二月十號下午兩點研習']) assert.equal(route(t), false, t);
});

function cloudAI(log) {
  return createPrincessAI({
    now: () => NOW, random: () => 0,
    api: {
      calendar: async () => ({ events: [{ id: 'a', date: '2026-11-27', time: '15:00', title: '機密會議' }], rev: 1 }),
      state: async () => ({ residents: {}, total: 0 }), propose: async () => ({ confirmToken: 't' }), commit: async () => ({ ok: true }),
      mode: async () => ({ mode: 'personal', cloud: true }),
      cloud: async (text, opts) => { log.push({ text, ...opts }); return '好喔！【1†source】看這裡 https://example.com/x 😊'; }
    }
  });
}
test('天氣與新聞要求搜尋，閒聊不搜尋；地名追問沿用搜尋', async () => {
  const log = [], a = cloudAI(log);
  await a.handle('陪我聊聊天');
  await a.handle('今天天氣如何');
  await a.handle('高雄呢');
  await a.handle('陪我聊聊天');
  assert.deepEqual(log.map(l => l.search), [false, true, true, false]);
  assert.equal(log[2].history.length, 4);
});
test('行事曆內容不會進入雲端上下文', async () => {
  const log = [], a = cloudAI(log);
  const q = await a.handle('今天有什麼行程');
  assert.match(q.reply, /機密會議/);
  await a.handle('下週一下午兩點開會'); await a.handle('不要');
  await a.handle('陪我聊聊天');
  assert.equal(log.length, 1);
  assert.ok(!JSON.stringify(log).includes('機密會議'));
  assert.ok(!JSON.stringify(log).includes('開會'));
});
test('雲端回覆清掉引用記號、表情符號與條列符號，保留分段與網址；唸的時候跳過網址', async () => {
  const { speakable } = await import('../../ai/princess-ai.js');
  assert.equal(cleanReply('**晴天**【2†L6-L10】喔 [氣象署](https://a.b) 😊\n- 明天見'), '晴天喔 氣象署 https://a.b\n明天見');
  // 網址裡的底線、波浪號、井字號不能被當成排版符號刪掉；句尾標點不算網址
  assert.equal(cleanReply('- [官方預告](https://www.youtube.com/watch?v=ab_c~1#t=3)\nMarvel：https://www.marvel.com/movies/avengers_doomsday。'),
    '官方預告 https://www.youtube.com/watch?v=ab_c~1#t=3\nMarvel：https://www.marvel.com/movies/avengers_doomsday。');
  assert.equal(speakable('官方預告 https://youtu.be/x_1 很好看。'), '官方預告 很好看。');
  assert.equal(cleanReply('第一段\n\n\n第二段'), '第一段\n第二段');
});
test('Groq 模式不限話題：請她做事時，就算有日期也交給 Groq，不當成行程', () => {
  for (const t of ['把這句翻成英文：我明天要開會', '幫我想一個星期六的家庭出遊行程', '中華隊昨天比賽贏了嗎', '幫我規劃明天下午的工作',
                   '幫我寫一封信給老闆說明天請假', '美國總統是誰', '幫我算 365 乘以 24', '解釋一下什麼是通膨', '最近有什麼好看的電影']) assert.equal(route(t), true, t);
  // 明確的行程動作仍在本機處理
  for (const t of ['幫我登記星期六家庭出遊', '取消明天的會議', '明天有什麼行程', '提醒我明天下午寫報告']) assert.equal(route(t), false, t);
});
test('分享心情或今天的事是聊天，不會被當成要登記的行程', async () => {
  const chatty = ['我今天過得不太好', '今天好開心', '我今天被老闆罵了', '今天工作好多', '我今天吃了牛肉麵', '昨天去看電影很好看', '明天要放假了好開心',
    '我明天要去台北開會好緊張', '我今天很忙', '今天加班到很晚', '明天不想上班'];
  for (const t of chatty) { const p = classify(t, { now: NOW }); assert.equal(p.intent, 'feeling', t); assert.equal(route(t), true, t); }
  // 有說要記、或是單純講安排，仍照行程處理
  for (const t of ['幫我登記明天去吃喜酒好開心', '提醒我明天下午去看牙醫', '明天下午三點開會', '我明天下午要去看牙醫'])
    assert.match(classify(t, { now: NOW }).intent, /^calendar_add/, t);
  // 離線時也不會跳出確認，而是先回應他的心情
  const a = createPrincessAI({ now: () => NOW, random: () => 0, api: { calendar: async () => ({ events: [], rev: 1 }), state: async () => ({ residents: {}, total: 0 }), mode: async () => ({ mode: 'official' }) } });
  const r = await a.handle('我今天過得不太好');
  assert.equal(r.confirm, undefined);
  assert.match(r.reply, /辛苦/);
});
test('「記住／記下」喜好或個人資料是長期記憶，不是登記行程', () => {
  for (const [t, mem] of [['記下我喜歡喝拿鐵', '我喜歡喝拿鐵'], ['幫我記一下我不吃牛肉', '我不吃牛肉'], ['記一下我對海鮮過敏', '我對海鮮過敏'],
                          ['幫我記我女兒生日是5月2日', '我女兒生日是5月2日'], ['記住我喜歡喝拿鐵', null]]) {
    const p = classify(t, { now: NOW }); assert.equal(p.intent, 'memory_add', t); if (mem) assert.equal(p.memText, mem, t);
  }
  for (const t of ['幫我記下明天下午三點開會', '記得提醒我明天去看牙醫', '幫我記下週五要交報告', '幫我登記星期六家庭出遊'])
    assert.match(classify(t, { now: NOW }).intent, /^calendar_add/, t);
});
test('請她做事的句子不先送去整理行程，直接聊天；長問題不截斷', async () => {
  const log = [], parsed = [];
  const a = createPrincessAI({
    now: () => NOW, random: () => 0,
    api: {
      calendar: async () => ({ events: [], rev: 1 }), state: async () => ({ residents: {}, total: 0 }),
      propose: async () => ({ confirmToken: 't' }), commit: async () => ({ ok: true }),
      mode: async () => ({ mode: 'personal', cloud: true, cloudCalendar: true }),
      cloudParse: async t => { parsed.push(t); return { intent: 'add', items: [{ date: '2026-11-28', time: '', title: '工作' }] }; },
      cloud: async (text, opts) => { log.push({ text, ...opts }); return '第一、先回信。\n第二、整理報告。'; }
    }
  });
  const r = await a.handle('幫我規劃明天下午的工作');
  assert.equal(parsed.length, 0);
  assert.equal(r.confirm, undefined);
  assert.equal(r.reply, '第一、先回信。\n第二、整理報告。');
  const long = '請幫我翻成英文：' + '我們明天會到現場查核設備的維護紀錄。'.repeat(20);
  await a.handle(long);
  assert.equal(log.at(-1).text, long);
});
test('「＋」附件：沒開 Groq 會提醒；開了就把圖片或檔案交給 Groq，聊天紀錄只記附了什麼', async () => {
  const off = createPrincessAI({ now: () => NOW, random: () => 0, api: { mode: async () => ({ mode: 'official' }), cloud: async () => 'x' } });
  assert.match((await off.ask('這是什麼', { kind: 'image', data: 'data:image/jpeg;base64,AAAA' })).reply, /先開啟 Groq AI/);
  const log = [];
  const on = createPrincessAI({ now: () => NOW, random: () => 0, api: { mode: async () => ({ mode: 'personal', cloud: true }), cloud: async (text, opts) => { log.push({ text, ...opts }); return '這是一隻貓喔。'; } } });
  const r = await on.ask('', { kind: 'image', data: 'data:image/jpeg;base64,AAAA', name: 'cat.jpg' });
  assert.equal(r.reply, '這是一隻貓喔。');
  assert.equal(log[0].attach.kind, 'image');
  assert.equal(log[0].search, false);
  assert.match(log[0].text, /看看這張圖片/);
  await on.ask('重點是什麼', { kind: 'text', text: '會議紀錄……', name: '紀錄.txt' });
  await on.handle('謝謝你');
  const hist = JSON.stringify(log.at(-1).history);
  assert.ok(hist.includes('（附上一張圖片）') && hist.includes('（附上檔案「紀錄.txt」）重點是什麼'));
  assert.ok(!hist.includes('base64') && !hist.includes('會議紀錄……'));
  assert.equal(log.at(-1).attach, undefined);
});
