// 定時關心與行程提醒：用模擬時鐘以桌布實際的 2 秒間隔檢查，量測觸發時間誤差
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createCare } = require('../../ai/care-schedule.cjs');

const STEP = 2000;   // 桌布每 2 秒檢查一次
const base = { every: 60, before: 10, dnd: false, remindInDnd: true, quiet: true, callMe: '', onPhone: false };
// 從 start 跑到 end，回傳每則訊息與觸發時間
function run(cfgAt, events, start, end, care = createCare()) {
  const out = [];
  for (let t = start.getTime(); t <= end.getTime(); t += STEP) {
    const now = new Date(t);
    for (const m of care.tick(typeof cfgAt === 'function' ? cfgAt(now) : cfgAt, events, now)) out.push({ ...m, at: now });
  }
  return { out, care };
}
const D = (h, m = 0, s = 0) => new Date(2026, 11, 1, h, m, s);
const ev = (time, title = '開會', date = '2026-12-01') => ({ id: title + time, date, time, title });

test('行程提醒：在開始前 10 分鐘那一刻提醒，誤差不超過 2 秒', () => {
  const { out } = run(base, [ev('14:00'), ev('15:30', '回診')], D(13, 0), D(16, 0));
  const r = out.filter(m => m.kind === 'remind');
  assert.equal(r.length, 2);
  assert.ok(Math.abs(r[0].at - D(13, 50)) <= STEP, '14:00 的行程應在 13:50 提醒');
  assert.ok(Math.abs(r[1].at - D(15, 20)) <= STEP, '15:30 的行程應在 15:20 提醒');
  assert.match(r[0].text, /再 10 分鐘（下午 2:00）就是「開會」/);
});
test('行程提醒：每個行程只提醒一次，重開桌布（還原狀態）也不重複', () => {
  const first = run(base, [ev('14:00')], D(13, 45), D(13, 52));
  assert.equal(first.out.filter(m => m.kind === 'remind').length, 1);
  const again = run(base, [ev('14:00')], D(13, 53), D(13, 59), createCare(JSON.parse(JSON.stringify(first.care.state()))));
  assert.equal(again.out.filter(m => m.kind === 'remind').length, 0);
});
test('行程提醒：桌布晚開（已過提醒時間、行程還沒開始）會補提醒；行程開始後不再提醒', () => {
  const late = run(base, [ev('14:00')], D(13, 56), D(13, 57));
  assert.equal(late.out.length, 1); assert.match(late.out[0].text, /再 4 分鐘/);
  const after = run(base, [ev('14:00')], D(14, 0, 30), D(14, 5));
  assert.equal(after.out.filter(m => m.kind === 'remind').length, 0);
});
test('行程提醒：整天行程、別天的行程不提醒；設為「不要」就不提醒', () => {
  const { out } = run(base, [ev(''), ev('14:00', '明天的會', '2026-12-02')], D(13, 0), D(15, 0));
  assert.equal(out.filter(m => m.kind === 'remind').length, 0);
  assert.equal(run({ ...base, before: 0 }, [ev('14:00')], D(13, 0), D(15, 0)).out.filter(m => m.kind === 'remind').length, 0);
});
test('定時關心：每 60 分鐘一次，誤差不超過 2 秒', () => {
  const { out } = run(base, [], D(9, 0), D(13, 0, 1));
  const c = out.filter(m => m.kind === 'care');
  assert.equal(c.length, 4);
  c.forEach((m, i) => assert.ok(Math.abs(m.at - D(10 + i, 0)) <= STEP, `第 ${i + 1} 次應在 ${10 + i}:00`));
  assert.match(c[2].text, /午餐|上午/, '12:00 的關心是午餐時段的話');
  for (const m of c) assert.match(m.text, /[？?]/, '每次關心都會好奇地問他一個問題：' + m.text);
});
test('定時關心：30 分鐘與 15 分鐘間隔', () => {
  for (const every of [30, 15]) {
    const c = run({ ...base, every }, [], D(9, 0), D(11, 0, 1)).out.filter(m => m.kind === 'care');
    assert.equal(c.length, 120 / every);
    c.forEach((m, i) => assert.ok(Math.abs(m.at - new Date(D(9, 0).getTime() + (i + 1) * every * 60e3)) <= STEP));
  }
});
test('勿擾：暫停定時關心；解除後不會一次補跳，而是照原來的節奏', () => {
  const cfg = now => ({ ...base, dnd: now < D(11, 30) });
  const c = run(cfg, [], D(9, 0), D(13, 0, 1)).out.filter(m => m.kind === 'care');
  assert.deepEqual(c.map(m => m.at.getHours()), [12, 13], '10、11 點被勿擾擋下，12、13 點照常');
  assert.ok(Math.abs(c[0].at - D(12, 0)) <= STEP);
});
test('勿擾：預設仍提醒行程；取消「勿擾時仍提醒行程」就完全安靜', () => {
  const dnd = { ...base, dnd: true };
  assert.equal(run(dnd, [ev('14:00')], D(13, 0), D(15, 0)).out.filter(m => m.kind === 'remind').length, 1);
  assert.equal(run({ ...dnd, remindInDnd: false }, [ev('14:00')], D(13, 0), D(15, 0)).out.length, 0);
});
test('睡眠時段 23:00–07:00 不主動關心，但行程提醒照常', () => {
  const { out } = run(base, [ev('23:30', '值班')], D(22, 30), new Date(2026, 11, 1, 23, 59, 58));
  assert.equal(out.filter(m => m.kind === 'care').length, 0, '23:30 那次關心在睡眠時段，不出現');
  assert.equal(out.filter(m => m.kind === 'remind').length, 1);
});
test('正在跟小公主講電話時不關心，講完從那時重新計時', () => {
  const cfg = now => ({ ...base, onPhone: now >= D(9, 50) && now < D(10, 20) });
  const c = run(cfg, [], D(9, 0), D(11, 30)).out.filter(m => m.kind === 'care');
  assert.equal(c.length, 1);
  assert.ok(Math.abs(c[0].at - D(11, 20)) <= STEP, '10:20 掛電話，11:20 才關心');
});
test('稱呼與隱藏行程名稱', () => {
  const { out } = run({ ...base, callMe: '毅明哥哥', maskTitles: true }, [ev('14:00', '機密會議')], D(13, 49), D(13, 51));
  assert.match(out[0].text, /^毅明哥哥，再 10 分鐘.*就是行程囉/);
  assert.doesNotMatch(out[0].text, /機密/);
});

test('行程結束 1 小時後，下一次關心會好奇地問他順不順利（只問一次）', () => {
  const { out } = run(base, [ev('09:30', '縣政府查核')], D(9, 0), D(12, 0, 1));
  const c = out.filter(m => m.kind === 'care');
  assert.equal(c.length, 3);
  assert.doesNotMatch(c[0].text, /查核/, '10:00 查核才開始半小時，還不問');
  assert.match(c[1].text, /「縣政府查核」.*(順利|怎麼樣)/, '11:00 問查核順不順利');
  assert.doesNotMatch(c[2].text, /查核/, '問過就不再問');
});
test('每個時段的關心都是對他好奇的問句', () => {
  const care = createCare();
  for (const h of [8, 12, 15, 19, 22]) {
    care.tick({ ...base, every: 15, quiet: false }, [], D(h, 0));
    const [m] = care.tick({ ...base, every: 15, quiet: false }, [], D(h, 15));
    assert.ok(m && /[？?]/.test(m.text), h + ' 點：' + (m && m.text));
  }
});

/* ---------- 自訂：喜歡被關心的時段 ---------- */
test('自訂時段：早上 8 點到 10 點之間問候 2 次，平均在 8:30 與 9:30，誤差 2 秒內', () => {
  const cfg = { ...base, every: -1, slots: [{ from: '08:00', to: '10:00', times: 2 }] };
  const c = run(cfg, [], D(7, 0), D(11, 0)).out.filter(m => m.kind === 'care');
  assert.equal(c.length, 2);
  assert.ok(Math.abs(c[0].at - D(8, 30)) <= STEP && Math.abs(c[1].at - D(9, 30)) <= STEP, c.map(m => m.at.toTimeString().slice(0, 8)).join(','));
});
test('自訂時段：早、中、晚各一次；每天重新開始；勿擾那一段跳過', () => {
  const slots = [{ from: '08:00', to: '10:00', times: 1 }, { from: '12:00', to: '13:30', times: 1 }, { from: '19:00', to: '21:30', times: 1 }];
  const day1 = run({ ...base, every: -1, slots }, [], D(7, 0), D(22, 0));
  assert.deepEqual(day1.out.filter(m => m.kind === 'care').map(m => m.at.getHours() + ':' + String(m.at.getMinutes()).padStart(2, '0')), ['9:00', '12:45', '20:15']);
  const day2 = run(now => ({ ...base, every: -1, slots, dnd: now.getHours() === 12 }), [], new Date(2026, 11, 2, 7, 0), new Date(2026, 11, 2, 22, 0), day1.care);
  assert.equal(day2.out.filter(m => m.kind === 'care').length, 2, '第二天照樣問候，勿擾的中午那次跳過');
});
test('自訂但還沒說時段：照他平常來聊天的時間（至少 3 次的前 3 個小時）；沒有資料就早中晚', () => {
  const hours = Array(24).fill(0); hours[10] = 5; hours[15] = 4; hours[21] = 3; hours[2] = 9; hours[8] = 1;
  const c = run({ ...base, every: -1, chatHours: hours }, [], D(7, 0), D(22, 59)).out.filter(m => m.kind === 'care');
  assert.deepEqual(c.map(m => m.at.getHours()), [10, 15, 21], '凌晨 2 點在睡眠時段不算，8 點只來過 1 次不算');
  const d = run({ ...base, every: -1 }, [], D(7, 0), D(22, 0)).out.filter(m => m.kind === 'care');
  assert.deepEqual(d.map(m => m.at.getHours()), [9, 12, 19]);
});
