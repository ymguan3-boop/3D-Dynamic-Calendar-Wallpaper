// 對話路由測試：確認流程、未確認寫入 0 次、補問、重複、多筆選擇、L2/L3 降級
// 本機服務以記憶體中的測試替身取代，計算實際寫入次數。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrincessAI } from '../../ai/princess-ai.js';
import { classify } from '../../ai/local-intent.js';
import { SENTENCES } from './sentences.mjs';

const NOW = () => new Date(2026, 10, 27, 10, 0, 0);
function fakeService(events = []) {
  const cal = { events: events.map(e => ({ ...e })), rev: 0 };
  const tokens = new Map();
  const stats = { writes: 0, proposals: 0 };
  return {
    stats, cal,
    calendar: async () => ({ events: cal.events.map(e => ({ ...e })), rev: cal.rev }),
    state: async () => ({ residents: { fox: 2, sheep: 2, bird: 1 }, total: 5 }),
    mode: async () => ({ mode: 'official', device: false, cloud: false }),
    propose: async ({ requestId, op, event, events, ops }) => { stats.proposals++; const t = 'tok' + stats.proposals; tokens.set(t, { requestId, op, event, events, ops }); return { confirmToken: t }; },
    commit: async ({ requestId, confirmToken }) => {
      const p = tokens.get(confirmToken);
      if (!p || p.requestId !== requestId) throw new Error('確認權杖無效');
      tokens.delete(confirmToken);
      stats.writes++;
      if (p.op === 'batch') p.ops.forEach((o, i) => { if (o.op === 'delete') cal.events = cal.events.filter(e => e.id !== o.event.id); else if (o.op === 'update') cal.events = cal.events.map(e => e.id === o.event.id ? { ...e, ...o.event } : e); else cal.events.push({ id: 'e' + stats.writes + '-' + i, ...o.event }); });
      if (p.op === 'add' && p.events) p.events.forEach((e, i) => cal.events.push({ id: 'e' + stats.writes + '-' + i, ...e }));
      else if (p.op === 'add') cal.events.push({ id: 'e' + stats.writes, ...p.event });
      if (p.op === 'update') cal.events = cal.events.map(e => e.id === p.event.id ? { ...e, ...p.event } : e);
      if (p.op === 'delete') cal.events = cal.events.filter(e => e.id !== p.event.id);
      cal.rev++;
      return { ok: true };
    }
  };
}
const ai = svc => createPrincessAI({ api: svc, now: NOW, random: () => 0 });

test('新增：先提案，確認後才寫入', async () => {
  const s = fakeService(), a = ai(s);
  const r1 = await a.handle('下週一下午兩點開會');
  assert.equal(r1.action, 'calendar_add');
  assert.match(r1.reply, /2026 年 11 月 30 日（一） 下午 2:00「開會」/);
  assert.equal(s.stats.writes, 0, '提案時不可寫入');
  const r2 = await a.handle('好');
  assert.equal(r2.committed, true);
  assert.equal(s.stats.writes, 1);
  assert.deepEqual(s.cal.events.map(e => [e.date, e.time, e.title]), [['2026-11-30', '14:00', '開會']]);
});
test('拒絕或換話題都不寫入', async () => {
  const s = fakeService(), a = ai(s);
  await a.handle('明天早上九點看醫生'); await a.handle('不要');
  await a.handle('後天晚上七點聚餐'); await a.handle('星球上有哪些居民');
  await a.handle('好');                       // 已換過話題，「好」不能再觸發寫入
  assert.equal(s.stats.writes, 0);
});
test('缺標題、缺日期、模糊週幾都會先問', async () => {
  const s = fakeService(), a = ai(s);
  let r = await a.handle('下週一下午兩點');
  assert.match(r.reply, /要記下什麼事情/);
  r = await a.handle('牙醫回診');
  assert.match(r.reply, /牙醫回診/); assert.equal(s.stats.writes, 0);
  await a.handle('不要');
  r = await a.handle('提醒我開會');
  assert.match(r.reply, /哪一天/);
  r = await a.handle('週五下午三點開會');
  assert.match(r.reply, /今天.*還是下週/);
  r = await a.handle('下週');
  assert.match(r.reply, /12 月 4 日/);
  assert.equal(s.stats.writes, 0);
});
test('重複行程會提醒，仍需確認', async () => {
  const s = fakeService([{ id: 'a', date: '2026-11-30', time: '14:00', title: '開會' }]), a = ai(s);
  const r = await a.handle('下週一下午兩點開會');
  assert.match(r.reply, /一模一樣/); assert.equal(s.stats.writes, 0);
});
test('刪除：多筆符合時先問第幾個，確認後只刪那一筆', async () => {
  const s = fakeService([
    { id: 'a', date: '2026-11-28', time: '12:00', title: '聚餐' },
    { id: 'b', date: '2026-11-28', time: '19:00', title: '家庭聚餐' },
    { id: 'c', date: '2026-11-29', time: '', title: '報告' }]), a = ai(s);
  let r = await a.handle('取消明天的聚餐');
  assert.match(r.reply, /第幾個/);
  r = await a.handle('第二個');
  assert.match(r.reply, /刪除.*家庭聚餐/);
  assert.equal(s.stats.writes, 0);
  await a.handle('確定');
  assert.deepEqual(s.cal.events.map(e => e.id), ['a', 'c']);
});
test('修改：改到新的日期與時間', async () => {
  const s = fakeService([{ id: 'a', date: '2026-11-28', time: '10:00', title: '會議' }]), a = ai(s);
  const r = await a.handle('把明天的會議改到後天下午三點');
  assert.match(r.reply, /改成 2026 年 11 月 29 日（日） 下午 3:00「會議」/);
  await a.handle('好');
  assert.deepEqual(s.cal.events[0], { id: 'a', date: '2026-11-29', time: '15:00', title: '會議' });
});
test('確認權杖只能用一次（重放被拒）', async () => {
  const s = fakeService(), a = ai(s);
  await a.handle('明天下午四點繳費');
  await a.handle('好');
  const r = await a.confirm();                 // 再確認一次：沒有待確認的提案
  assert.match(r.reply, /沒有需要確認/);
  assert.equal(s.stats.writes, 1);
});
test('找不到的行程不會亂刪', async () => {
  const s = fakeService([{ id: 'a', date: '2026-11-28', time: '10:00', title: '會議' }]), a = ai(s);
  const r = await a.handle('刪除下週三的面試');
  assert.match(r.reply, /找不到/); assert.equal(s.stats.writes, 0);
});
test('查詢只依真實行程回答，不捏造', async () => {
  const s = fakeService([{ id: 'a', date: '2026-11-27', time: '15:00', title: '簡報' }]), a = ai(s);
  let r = await a.handle('今天有什麼行程');
  assert.match(r.reply, /1 個行程喔：11\/27 下午 3:00「簡報」/);
  r = await a.handle('明天有什麼行程');
  assert.match(r.reply, /沒有行程/);
});
test('公務模式：非行事曆聊天只用 L1，不呼叫裝置端或雲端', async () => {
  const s = fakeService(); let called = 0;
  s.device = async () => { called++; return '裝置端'; }; s.cloud = async () => { called++; return '雲端'; };
  const a = ai(s);
  const r = await a.handle('跟我聊聊量子力學');
  assert.equal(r.source, 'L1'); assert.equal(called, 0);
});
test('個人模式：雲端失敗（429／斷網）回到 L1', async () => {
  const s = fakeService();
  s.mode = async () => ({ mode: 'personal', device: false, cloud: true });
  s.cloud = async () => { throw new Error('429'); };
  const r = await ai(s).handle('跟我聊聊量子力學');
  assert.equal(r.source, 'L1');
});
test('L2 回覆會清除 HTML 且沒有操作權', async () => {
  const s = fakeService();
  s.mode = async () => ({ mode: 'device', device: true, cloud: false });
  s.device = async () => '<img src=x onerror=alert(1)>你好，我是裝置端模型';
  const r = await ai(s).handle('說個冷知識');
  assert.equal(r.source, 'L2'); assert.equal(r.action, 'none'); assert.doesNotMatch(r.reply, /</);
});
test('主動問候：冷卻 15 分鐘、每小時最多 2 次、勿擾不問候', async () => {
  let t = new Date(2026, 10, 27, 9, 0).getTime();
  const a = createPrincessAI({ api: fakeService(), now: () => new Date(t), random: () => 0 });
  assert.ok(a.proactiveGreeting());
  t += 10 * 60e3; assert.equal(a.proactiveGreeting(), null);
  t += 6 * 60e3; assert.ok(a.proactiveGreeting());
  t += 20 * 60e3; assert.equal(a.proactiveGreeting(), null, '一小時內第三次');
  t += 60 * 60e3; a.dnd = true; assert.equal(a.proactiveGreeting(), null);
});
test('30 句語音測試語句的文字意圖正確率（目標 ≥90%）', () => {
  let ok = 0; const bad = [];
  for (const [text, intent] of SENTENCES) {
    const got = classify(text, { now: NOW() }).intent;
    if (got === intent) ok++; else bad.push(`「${text}」期望 ${intent} 實得 ${got}`);
  }
  if (bad.length) console.log('意圖錯誤：\n  ' + bad.join('\n  '));
  console.log(`文字意圖正確率 ${ok}/${SENTENCES.length}`);
  assert.ok(SENTENCES.length >= 30);
  assert.ok(ok / SENTENCES.length >= .9);
});

/* ---------- 批次行程（今天 2026-12-01 星期二） ---------- */
const DEC1 = () => new Date(2026, 11, 1, 10, 0, 0);
const batchAi = svc => createPrincessAI({ api: svc, now: DEC1, random: () => 0 });
const rows = s => s.cal.events.map(e => [e.date, e.time, e.title]).sort((a, b) => (a[0] + a[1]).localeCompare(b[0] + b[1]));
for (const [say, want] of [
  ['星期一至星期四去縣政府查核', [['2026-12-07', '', '縣政府查核'], ['2026-12-08', '', '縣政府查核'], ['2026-12-09', '', '縣政府查核'], ['2026-12-10', '', '縣政府查核']]],
  ['星期一早上去台北開會，下午回辦公室', [['2026-12-07', '09:00', '台北開會'], ['2026-12-07', '14:00', '回辦公室']]],
  ['星期一去宜蘭開會，星期二去公所查核，星期四要回診', [['2026-12-07', '', '宜蘭開會'], ['2026-12-08', '', '公所查核'], ['2026-12-10', '', '回診']]],
  ['星期一、二、四、五都要去醫院', [['2026-12-07', '', '醫院'], ['2026-12-08', '', '醫院'], ['2026-12-10', '', '醫院'], ['2026-12-11', '', '醫院']]],
  ['禮拜一去宜蘭開會禮拜二去公所查核禮拜四要回診', [['2026-12-07', '', '宜蘭開會'], ['2026-12-08', '', '公所查核'], ['2026-12-10', '', '回診']]],
  ['下週一到週三每天早上九點晨會', [['2026-12-07', '09:00', '晨會'], ['2026-12-08', '09:00', '晨會'], ['2026-12-09', '09:00', '晨會']]],
  ['星期五到下星期一出差', [['2026-12-04', '', '出差'], ['2026-12-05', '', '出差'], ['2026-12-06', '', '出差'], ['2026-12-07', '', '出差']]],
  ['星期三下午三點和星期四上午十點看牙', [['2026-12-02', '15:00', '看牙'], ['2026-12-03', '10:00', '看牙']]],
]) test('批次行程：' + say, async () => {
  const s = fakeService(), a = batchAi(s);
  const r1 = await a.handle(say);
  assert.ok(r1.confirm, '要先請使用者確認'); assert.equal(s.stats.writes, 0, '確認前不可寫入');
  assert.match(r1.reply, new RegExp('記下 ' + want.length + ' 個行程'));
  const r2 = await a.handle('好');
  assert.equal(r2.committed, true); assert.equal(s.stats.writes, 1, '一次確認、一次寫入');
  assert.deepEqual(rows(s), want);
});
test('批次行程：說「不要」就一個都不寫', async () => {
  const s = fakeService(), a = batchAi(s);
  await a.handle('星期一至星期四去縣政府查核'); await a.handle('不要');
  assert.equal(s.stats.writes, 0); assert.equal(s.cal.events.length, 0);
});
test('批次行程：沒說幾點會先告知預設時間', async () => {
  const r = await batchAi(fakeService()).handle('星期一早上去台北開會，下午回辦公室');
  assert.match(r.reply, /早上記成 9 點、下午記成 2 點/);
});
test('批次行程：單一行程與查詢不受影響', async () => {
  assert.equal(classify('下週一下午兩點開會', { now: DEC1() }).intent, 'calendar_add');
  assert.equal(classify('星期一到星期四有什麼行程', { now: DEC1() }).intent, 'calendar_query');
});

/* ---------- 自訂主動問候：小公主先問喜歡的時段 ---------- */
import { parseCareSlots } from '../../ai/local-intent.js';
test('解析喜歡被關心的時段', () => {
  assert.deepEqual(parseCareSlots('早上、中午、晚上').map(x => x.from), ['08:00', '12:00', '19:00']);
  assert.deepEqual(parseCareSlots('早中晚').length, 3);
  assert.deepEqual(parseCareSlots('早上8點到10點之間問候2次'), [{ from: '08:00', to: '10:00', times: 2 }]);
  assert.deepEqual(parseCareSlots('下午兩點到四點和睡前'), [{ from: '14:00', to: '16:00', times: 1 }, { from: '22:00', to: '23:00', times: 1 }]);
  assert.equal(parseCareSlots('隨便啦'), null);
  assert.equal(classify('明天早上提醒我開會', { now: DEC1() }).intent, 'calendar_add', '「提醒我」還是行程');
  assert.equal(classify('以後早上和晚上關心我', { now: DEC1() }).intent, 'care_times');
});
function careSvc() { const s = fakeService(); s.saved = []; s.careSlots = async slots => { s.saved.push(slots); return { ok: true }; }; return s; }
test('選了自訂：小公主先問，回答後存下時段並說出來', async () => {
  const s = careSvc(), a = batchAi(s);
  const q = a.askCareTimes();
  assert.match(q.reply, /什麼時候關心你/);
  const r = await a.handle('早上8點到10點之間問候2次，還有晚上');
  assert.deepEqual(s.saved[0], [{ from: '08:00', to: '10:00', times: 2 }, { from: '19:00', to: '21:30', times: 1 }]);
  assert.match(r.reply, /上午 8:00～10:00 問候 2 次、晚上 7:00～9:30/);
});
test('選了自訂：說「都可以」就照聊天習慣；聽不懂會再問一次', async () => {
  const s = careSvc(), a = batchAi(s);
  a.askCareTimes();
  const r1 = await a.handle('嗯嗯');
  assert.match(r1.reply, /聽不太出來/); assert.equal(s.saved.length, 0);
  const r2 = await a.handle('都可以啦');
  assert.deepEqual(s.saved[0], []); assert.match(r2.reply, /平常來找我聊天的時間/);
});
test('平常聊天時說「改成中午問候我」也會更新時段', async () => {
  const s = careSvc(), a = batchAi(s);
  await a.handle('改成中午問候我');
  assert.deepEqual(s.saved[0], [{ from: '12:00', to: '13:30', times: 1 }]);
});

/* ---------- 批次行程：今天、明天、後天、大後天… ---------- */
for (const [say, want] of [
  ['幫我登記今天，明天，大後天要查核', [['2026-12-01', '', '查核'], ['2026-12-02', '', '查核'], ['2026-12-04', '', '查核']]],
  ['今天明天大後天要查核', [['2026-12-01', '', '查核'], ['2026-12-02', '', '查核'], ['2026-12-04', '', '查核']]],
  ['今明兩天去台北出差', [['2026-12-01', '', '台北出差'], ['2026-12-02', '', '台北出差']]],
  ['明後天都要回診', [['2026-12-02', '', '回診'], ['2026-12-03', '', '回診']]],
  ['明天早上開會後天下午拜訪客戶', [['2026-12-02', '09:00', '開會'], ['2026-12-03', '14:00', '拜訪客戶']]],
]) test('批次行程（相對日）：' + say, async () => {
  const s = fakeService(), a = batchAi(s);
  const r1 = await a.handle(say);
  assert.ok(r1.confirm); assert.equal(s.stats.writes, 0);
  await a.handle('好');
  assert.deepEqual(rows(s), want);
});
test('批次確認用民國日期並標示整天：今天（115/12/1）整天「查核」', async () => {
  const r = await batchAi(fakeService()).handle('幫我登記今天，明天，大後天要查核');
  assert.match(r.reply, /今天（115\/12\/1）整天「查核」、明天（115\/12\/2）整天「查核」、大後天（115\/12\/4）整天「查核」/);
});

/* ---------- 批次取消＋登記 ---------- */
const OLD = [{ id: 'a', date: '2026-12-01', time: '', title: '縣政府查核' }, { id: 'b', date: '2026-12-02', time: '', title: '縣政府查核' }, { id: 'c', date: '2026-12-02', time: '18:00', title: '聚餐' }, { id: 'd', date: '2026-12-03', time: '', title: '回診' }];
test('取消明天的縣政府查核，改登記大後天的縣政府查核：一次確認、一次寫入', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  const r1 = await a.handle('取消明天的縣政府查核,改登記大後天的縣政府查核');
  assert.ok(r1.confirm); assert.equal(s.stats.writes, 0, '確認前不可變動');
  assert.ok(r1.reply.includes('取消 明天（115/12/2）整天「縣政府查核」；登記 大後天（115/12/4）整天「縣政府查核」'), r1.reply);
  const r2 = await a.handle('好');
  assert.equal(r2.committed, true); assert.equal(s.stats.writes, 1);
  assert.deepEqual(rows(s), [['2026-12-01', '', '縣政府查核'], ['2026-12-02', '18:00', '聚餐'], ['2026-12-03', '', '回診'], ['2026-12-04', '', '縣政府查核']]);
});
test('批次取消：取消今天、明天的查核（同一天的聚餐不動）', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  const r1 = await a.handle('取消今天、明天的查核');
  assert.ok(r1.reply.includes('取消 今天（115/12/1）整天「縣政府查核」；取消 明天（115/12/2）整天「縣政府查核」'), r1.reply);
  await a.handle('好');
  assert.deepEqual(rows(s), [['2026-12-02', '18:00', '聚餐'], ['2026-12-03', '', '回診']]);
});
test('批次取消：找不到的那天會說明並跳過；說「不要」就都不動', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  const r1 = await a.handle('取消明天和大後天的縣政府查核');
  assert.ok(r1.reply.includes('大後天（115/12/4）「縣政府查核」找不到'), r1.reply);
  await a.handle('不要');
  assert.equal(s.stats.writes, 0); assert.equal(s.cal.events.length, 4);
});
test('單一取消仍走原本流程；「把…改到…」仍是修改', async () => {
  assert.equal(classify('取消明天的聚餐', { now: DEC1() }).intent, 'calendar_delete');
  assert.equal(classify('把明天的會議改到後天', { now: DEC1() }).intent, 'calendar_update');
  assert.equal(classify('取消靜音', { now: DEC1() }).intent, 'unmute');
});
/* ---------- 補問中換話題 ---------- */
test('問喜歡的時段時改說登記行程：先處理行程，完成後再問一次，不會誤存成「都可以」', async () => {
  const s = careSvc(), a = batchAi(s);
  a.askCareTimes();
  const r1 = await a.handle('幫我登記，今天明天，大後天都要去縣政府查核');
  assert.ok(r1.confirm); assert.match(r1.reply, /記下 3 個行程/);
  const r2 = await a.handle('好');
  assert.equal(r2.committed, true); assert.match(r2.reply, /還沒跟我說喜歡我在什麼時候關心你/);
  assert.equal(s.saved.length, 0, '換話題不能被當成「都可以」');
  await a.handle('晚上好了');
  assert.deepEqual(s.saved[0], [{ from: '19:00', to: '21:30', times: 1 }]);
});
test('問「要記下什麼事情」時改問行程：照新話題回答，不會把問句記成行程標題', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  const r1 = await a.handle('明天下午三點');
  assert.match(r1.reply, /要記下什麼事情/);
  const r2 = await a.handle('後天有什麼行程');
  assert.equal(r2.action, 'calendar_query'); assert.equal(s.stats.proposals, 0);
});

/* ---------- 取消＋改期、「這個行程」（使用者截圖的對話） ---------- */
const ONE = [{ id: 'x', date: '2026-12-02', time: '', title: '縣政府查核', color: '#4f6d8f' }];
test('截圖對話 1：「幫我取消明天的行程，改到大後天」→ 把明天的縣政府查核改到大後天', async () => {
  const s = fakeService(ONE), a = batchAi(s);
  const r1 = await a.handle('幫我取消明天的行程，改到大後天');
  assert.ok(r1.confirm, r1.reply);
  assert.ok(r1.reply.includes('改 明天（115/12/2）整天「縣政府查核」→ 大後天（115/12/4）整天'), r1.reply);
  assert.doesNotMatch(r1.reply, /改到」|先問我/);
  await a.handle('好');
  assert.deepEqual(s.cal.events, [{ id: 'x', date: '2026-12-04', time: '', title: '縣政府查核', color: '#4f6d8f' }], '同一個行程改日期，顏色與編號不變');
});
test('截圖對話 2：先問「明天有什麼行程？」，再說「幫我取消這個行程改到後天改到大後天」→ 以最後說的大後天為準', async () => {
  const s = fakeService(ONE), a = batchAi(s);
  await a.handle('明天有什麼行程？');
  const r = await a.handle('幫我取消這個行程改到後天改到大後天');
  assert.ok(r.confirm, r.reply);
  assert.ok(r.reply.includes('改 明天（115/12/2）整天「縣政府查核」→ 大後天（115/12/4）'), r.reply);
  await a.handle('好');
  assert.equal(s.cal.events[0].date, '2026-12-04');
});
test('「取消這個行程」「把這個行程改到大後天」：指剛剛談到的行程', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  await a.handle('後天有什麼行程');
  const r1 = await a.handle('取消這個行程');
  assert.ok(r1.confirm && /回診/.test(r1.reply), r1.reply);
  await a.handle('不要');
  const r2 = await a.handle('把這個行程改到大後天');
  assert.ok(r2.confirm && /回診/.test(r2.reply) && /12 月 4 日/.test(r2.reply), r2.reply);
});
test('沒說名稱就列出那天的每一個行程；那天沒有行程就直接說，不叫使用者自己去查', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  const r1 = await a.handle('取消明天的行程，改到大後天');
  assert.ok(r1.reply.includes('改 明天（115/12/2）整天「縣政府查核」') && r1.reply.includes('改 明天（115/12/2）晚上 6:00「聚餐」→ 大後天（115/12/4）晚上 6:00'), r1.reply);
  const r2 = await batchAi(fakeService(OLD)).handle('取消下週一的行程，改到下週二');
  assert.match(r2.reply, /沒有行程/); assert.doesNotMatch(r2.reply, /先問我/);
  const r3 = await batchAi(fakeService([])).handle('取消這個行程');
  assert.match(r3.reply, /哪一個行程/);
});
test('「取消明天的查核改到大後天下午兩點」：日期和時間都改', async () => {
  const s = fakeService(OLD), a = batchAi(s);
  await a.handle('取消明天的查核改到大後天下午兩點'); await a.handle('好');
  assert.deepEqual(rows(s).find(r => r[2] === '縣政府查核' && r[0] === '2026-12-04'), ['2026-12-04', '14:00', '縣政府查核']);
});

/* ---------- Groq 模式：請 Groq 整理行程，再走本機確認（模擬 Groq 回覆） ---------- */
function groqSvc(events, reply) {
  const s = fakeService(events); s.parsed = [];
  s.mode = async () => ({ mode: 'personal', cloud: true, cloudAllowed: true, cloudCalendar: true });
  s.cloud = async () => '（聊天回覆）';
  s.cloudParse = async text => { s.parsed.push(text); if (reply instanceof Error) throw reply; return typeof reply === 'function' ? reply(text) : reply; };
  return s;
}
test('Groq 模式：「明天要去縣政府那邊做查核的工作」→ Groq 整理成「縣政府查核」，確認後才寫入', async () => {
  const s = groqSvc([], { intent: 'add', items: [{ date: '2026-12-02', time: '', title: '縣政府查核' }], to: { date: '', time: '' } }), a = batchAi(s);
  const r = await a.handle('明天要去縣政府那邊做查核的工作');
  assert.equal(s.parsed.length, 1, '只送這一句給 Groq');
  assert.ok(r.confirm && r.groq, r.reply);
  assert.match(r.reply, /Groq 幫忙整理.*「縣政府查核」/);
  assert.equal(s.stats.writes, 0);
  await a.handle('好');
  assert.deepEqual(rows(s), [['2026-12-02', '', '縣政府查核']]);
});
test('Groq 模式：Groq 算出的日期跟本機不同時，不採用 Groq（照本機的結果）', async () => {
  const s = groqSvc([], { intent: 'add', items: [{ date: '2026-12-09', time: '', title: '縣政府查核' }] }), a = batchAi(s);
  const r = await a.handle('明天要去縣政府查核');
  assert.ok(!r.groq); assert.match(r.reply, /12 月 2 日/);
});
test('Groq 模式：本機聽不懂的說法交給 Groq 整理（批次）', async () => {
  const s = groqSvc([], { intent: 'add', items: [{ date: '2026-12-07', time: '09:00', title: '台北開會' }, { date: '2026-12-07', time: '14:00', title: '回辦公室' }] }), a = batchAi(s);
  const r = await a.handle('下禮拜一那天先上台北開個會再回辦公室');
  assert.ok(r.confirm && r.groq, r.reply);
  assert.match(r.reply, /記下 2 個行程/);
});
test('Groq 模式：取消與改期也能整理，一樣要確認；Groq 失敗就照本機處理', async () => {
  const s = groqSvc(OLD, { intent: 'move', items: [{ date: '2026-12-02', time: '', title: '縣政府查核' }], to: { date: '2026-12-04', time: '' } }), a = batchAi(s);
  const r = await a.handle('明天縣政府那個查核幫我挪到大後天去');
  assert.ok(r.confirm && /縣政府查核/.test(r.reply) && /大後天（115\/12\/4）|12 月 4 日/.test(r.reply), r.reply);
  await a.handle('好');
  assert.ok(rows(s).some(x => x[0] === '2026-12-04' && x[2] === '縣政府查核'), '查核改到 12/4');
  const s2 = groqSvc([], new Error('offline')), a2 = batchAi(s2);
  const r2 = await a2.handle('明天下午三點開會');
  assert.ok(r2.confirm && !r2.groq); assert.match(r2.reply, /下午 3:00「開會」/);
});
test('本機模式或關閉「Groq 整理行程」時，不會把行程句子送到 Groq', async () => {
  const s = groqSvc([], { intent: 'add', items: [{ date: '2026-12-02', time: '', title: 'x' }] });
  s.mode = async () => ({ mode: 'official', cloud: false });
  await batchAi(s).handle('明天要去縣政府那邊做查核的工作');
  const s2 = groqSvc([], { intent: 'add', items: [{ date: '2026-12-02', time: '', title: 'x' }] });
  s2.mode = async () => ({ mode: 'personal', cloud: true, cloudCalendar: false });
  await batchAi(s2).handle('明天要去縣政府那邊做查核的工作');
  assert.equal(s.parsed.length + s2.parsed.length, 0);
});

/* ---------- 實測對話重現：聊天與換話題（Groq 模式，模擬回覆） ---------- */
function chatSvc(events = []) {
  const s = groqSvc(events, { intent: 'none', items: [] }); s.chats = [];
  s.cloud = async text => { s.chats.push(text); return '（Groq 聊天回覆）'; };
  return s;
}
test('「明天下午三點」後改問「妳最喜歡什麼顏色」：不會記成行程，回答後提醒剛剛還沒說要記什麼', async () => {
  const s = chatSvc(), a = batchAi(s);
  assert.match((await a.handle('明天下午三點')).reply, /要記下什麼事情/);
  const r = await a.handle('妳最喜歡什麼顏色');
  assert.ok(!r.confirm, r.reply);
  assert.equal(s.chats.at(-1), '妳最喜歡什麼顏色', '交給 Groq 聊天');
  assert.match(r.reply, /剛剛.*下午 3:00要記什麼還沒說/);
});
test('Groq 模式：「妳呢？今天在星球上做什麼」交給 Groq 接著聊；問居民數量仍用本機資料', async () => {
  const s = chatSvc(), a = batchAi(s);
  await a.handle('妳呢？今天在星球上做什麼');
  assert.equal(s.chats.at(-1), '妳呢？今天在星球上做什麼');
  const r = await a.handle('星球上有幾隻居民');
  assert.match(r.reply, /5 位居民/);
});
test('確認中換話題：先回答，再說剛剛那筆先不記；之後只回「好」會說明，不會寫入', async () => {
  const s = chatSvc(), a = batchAi(s);
  assert.ok((await a.handle('幫我登記後天早上九點去醫院回診')).confirm);
  const r1 = await a.handle('等一下，妳覺得我該不該換工作');
  assert.match(r1.reply, /剛剛要記的「醫院回診」我先不記囉/);
  const r2 = await a.handle('好');
  assert.match(r2.reply, /先放下了/); assert.equal(s.stats.writes, 0);
});
test('本機已經整理乾淨的行程不送 Groq（省用量）；名稱雜亂才送', async () => {
  const s = groqSvc([], { intent: 'add', items: [{ date: '2026-12-03', time: '10:00', title: '與廠商談合約' }] }), a = batchAi(s);
  await a.handle('幫我登記後天早上九點去醫院回診'); await a.handle('不要');
  assert.equal(s.parsed.length, 0);
  const r = await a.handle('後天早上十點跟廠商約在公司談合約');
  assert.equal(s.parsed.length, 1); assert.match(r.reply, /「與廠商談合約」/);
});

test('確認卡片的「修改」：改名稱後重新確認，日期時間不變，確認前不寫入', async () => {
  const s = fakeService(), a = ai(s);
  const r1 = await a.handle('明天要去縣政府那邊做查核的工作');
  assert.equal(r1.action, 'calendar_add');
  const r2 = await a.editPending(['縣政府查核']);
  assert.match(r2.reply, /^改好了！/);
  assert.equal(r2.event.title, '縣政府查核');
  assert.equal(r2.event.date, r1.event.date);
  assert.equal(r2.event.time, r1.event.time);
  assert.equal(s.stats.writes, 0);
  await a.handle('不要');
  assert.equal(s.stats.writes, 0);
  // 批次：每一筆各自改名
  const b1 = await a.handle('幫我登記今天，明天，大後天要查核');
  assert.equal(b1.events.length, 3);
  const b2 = await a.editPending(['縣府查核', '公所查核', '鄉公所會勘']);
  assert.deepEqual(b2.events.map(e => e.title), ['縣府查核', '公所查核', '鄉公所會勘']);
  assert.deepEqual(b2.events.map(e => e.date), b1.events.map(e => e.date));
  await a.confirm();
  assert.equal(s.stats.writes, 1);
  assert.deepEqual(s.cal.events.map(e => e.title), ['縣府查核', '公所查核', '鄉公所會勘']);
  // 空白名稱不接受；沒有待確認的行程時也不會亂改
  await a.handle('下週一下午兩點開會');
  assert.match((await a.editPending(['  '])).reply, /不能空白/);
  assert.ok(a.pending);
  a.cancel();
  assert.match((await a.editPending(['x'])).reply, /沒有可以修改/);
});

test('批次登記：明確日期（12月16號、12/16、16號）也會分開記成多筆', () => {
  const now = new Date(2026, 11, 1, 10);
  const c = t => classify(t, { now });
  let p = c('幫我登記12月16號要到投誠政公所插盒,12月17號要到羅東政公所插盒');
  assert.equal(p.intent, 'calendar_add_batch');
  assert.deepEqual(p.events.map(e => [e.date, e.title]), [['2026-12-16', '投誠政公所插盒'], ['2026-12-17', '羅東政公所插盒']]);
  p = c('12/16下午兩點開會，12/18上午去宜蘭');
  assert.deepEqual(p.events.map(e => [e.date, e.time]), [['2026-12-16', '14:00'], ['2026-12-18', '09:00']]);
  p = c('16號去台北開會17號回診');
  assert.deepEqual(p.events.map(e => [e.date, e.title]), [['2026-12-16', '台北開會'], ['2026-12-17', '回診']]);
  p = c('十二月十六號跟十二月十八號都要去醫院');
  assert.deepEqual(p.events.map(e => e.date), ['2026-12-16', '2026-12-18']);
  p = c('明天去台北開會，12月10號去宜蘭');
  assert.deepEqual(p.events.map(e => e.date), ['2026-12-02', '2026-12-10']);
  // 取消也一樣：兩個明確日期一起取消
  p = c('取消12月16號和12月17號的公所查核');
  assert.equal(p.intent, 'calendar_batch');
  assert.deepEqual(p.ops[0].dates, ['2026-12-16', '2026-12-17']);
  assert.equal(p.ops[0].title, '公所查核');
  // 只有一個日期仍是單筆
  assert.equal(c('幫我登記12月20號整天研習').intent, 'calendar_add');
});
