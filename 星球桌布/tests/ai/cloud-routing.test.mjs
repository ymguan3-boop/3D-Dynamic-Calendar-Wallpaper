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
test('雲端回覆清掉引用記號、網址與表情符號', () => {
  assert.equal(cleanReply('**晴天**【2†L6-L10】喔 [氣象署](https://a.b) 😊\n- 明天見'), '晴天喔 氣象署 - 明天見');
});
