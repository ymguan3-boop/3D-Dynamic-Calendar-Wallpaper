// 記憶推理：每日例行事（記憶）與每週固定行程漏記（行事曆），用模擬時鐘以桌布的 2 秒間隔檢查
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createCare, parseRoutine, missingWeekly } = require('../../ai/care-schedule.cjs');

const cfg = { every: 0, before: 0, dnd: false, quiet: true, callMe: '', onPhone: false, routines: [] };
const D = (s, h = 0, m = 0) => { const [y, mo, d] = s.split('-').map(Number); return new Date(y, mo - 1, d, h, m); };
function run(c, conf, events, start, end) {
  const out = [];
  for (let t = start.getTime(); t <= end.getTime(); t += 2000) for (const m of c.tick(conf, events, new Date(t))) out.push({ ...m, at: new Date(t) });
  return out;
}
const weekly = [['2026-11-11', '10:00'], ['2026-11-18', '10:00'], ['2026-11-25', '10:30']].map(([date, time], i) => ({ id: 'w' + i, date, time, title: '部門週會' }));

test('parseRoutine：時間、時段與事情', () => {
  assert.deepEqual(parseRoutine('每天晚上9點要吃藥'), { time: '21:00', what: '吃藥' });
  assert.deepEqual(parseRoutine('我每天早上八點半都會吃降血壓藥'), { time: '08:30', what: '吃降血壓藥' });
  assert.deepEqual(parseRoutine('記住我每日下午3:00要喝水'), { time: '15:00', what: '喝水' });
  assert.deepEqual(parseRoutine('每天晚上十點十五分擦藥'), { time: '22:15', what: '擦藥' });
  assert.deepEqual(parseRoutine('每天中午12點運動'), { time: '12:00', what: '運動' });
  assert.equal(parseRoutine('每天都很開心'), null);
  assert.equal(parseRoutine('我現在不用每天9點吃藥了'), null);
  assert.equal(parseRoutine('明天晚上9點聚餐'), null);
});

test('每日例行事：到時間問一次，不重複；等一下再問會在 15 分鐘後再問', () => {
  const c = createCare(), conf = { ...cfg, routines: ['每天晚上9點要吃藥'] };
  const a = run(c, conf, [], D('2026-12-01', 20, 50), D('2026-12-01', 21, 10));
  assert.equal(a.length, 1);
  assert.equal(a[0].at.getHours() * 60 + a[0].at.getMinutes(), 21 * 60);
  assert.match(a[0].text, /晚上 9:00了，吃藥了嗎/);
  assert.deepEqual(a[0].actions.map(x => x.id), ['done', 'snooze']);
  // 按「15 分鐘後再問我」（用模擬時鐘：把 snooze 換算成模擬時間）
  const realNow = Date.now; Date.now = () => D('2026-12-01', 21, 10).getTime();
  try { c.snooze(a[0].key, 15); } finally { Date.now = realNow; }
  const b = run(c, conf, [], D('2026-12-01', 21, 10, 2), D('2026-12-01', 21, 40));
  assert.equal(b.length, 1);
  assert.equal(b[0].at.getMinutes(), 25);
  // 隔天照樣會問
  assert.equal(run(c, conf, [], D('2026-12-02', 20, 59), D('2026-12-02', 21, 1)).length, 1);
});

test('每日例行事：晚開桌布 3 小時內補問，超過就不問；勿擾與睡眠時段不問', () => {
  const conf = { ...cfg, routines: ['每天下午2點吃藥'] };
  assert.equal(run(createCare(), conf, [], D('2026-12-01', 16, 30), D('2026-12-01', 16, 31)).length, 1);
  assert.equal(run(createCare(), conf, [], D('2026-12-01', 17, 30), D('2026-12-01', 17, 31)).length, 0);
  assert.equal(run(createCare(), { ...conf, dnd: true }, [], D('2026-12-01', 13, 59), D('2026-12-01', 14, 5)).length, 0);
  assert.equal(run(createCare(), { ...cfg, routines: ['每天晚上11點半吃藥'] }, [], D('2026-12-01', 23, 29), D('2026-12-01', 23, 40)).length, 0);
  assert.equal(run(createCare(), { ...conf, infer: false }, [], D('2026-12-01', 13, 59), D('2026-12-01', 14, 5)).length, 0);
});

test('固定行程：過去 4 週有 3 週，這週沒登記 → 前一天 9 點後問一次，可一鍵登記', () => {
  const m = missingWeekly(weekly, D('2026-12-02'));
  assert.deepEqual(m, [{ title: '部門週會', time: '10:00', color: undefined, date: '2026-12-02' }]);
  const c = createCare();
  const out = run(c, cfg, weekly, D('2026-12-01', 8, 50), D('2026-12-01', 12, 0));
  assert.equal(out.length, 1);
  assert.equal(out[0].at.getHours(), 9);
  assert.match(out[0].text, /明天星期三.*「部門週會」.*漏記/);
  assert.deepEqual(out[0].actions[0].event, { date: '2026-12-02', time: '10:00', title: '部門週會', color: undefined });
  // 問過了，當天行程前不會再問一次
  assert.equal(run(c, cfg, weekly, D('2026-12-02', 8, 0), D('2026-12-02', 9, 30)).length, 0);
});

test('固定行程：已登記、只出現 2 週、或當天行程已開始都不問；當天才開桌布就在行程前問', () => {
  const done = [...weekly, { id: 'x', date: '2026-12-02', time: '10:00', title: '部門週會 ' }];
  assert.equal(run(createCare(), cfg, done, D('2026-12-01', 9, 0), D('2026-12-01', 9, 5)).length, 0);
  assert.equal(run(createCare(), cfg, weekly.slice(1), D('2026-12-01', 9, 0), D('2026-12-01', 9, 5)).length, 0);
  const today = run(createCare(), cfg, weekly, D('2026-12-02', 8, 0), D('2026-12-02', 8, 1));
  assert.equal(today.length, 1);
  assert.match(today[0].text, /今天星期三/);
  assert.equal(run(createCare(), cfg, weekly, D('2026-12-02', 9, 55), D('2026-12-02', 10, 30)).length, 0);
});

test('隱藏行程名稱時不說出內容', () => {
  const a = run(createCare(), { ...cfg, maskTitles: true, routines: ['每天晚上9點要吃藥'] }, weekly, D('2026-12-01', 20, 59), D('2026-12-01', 21, 1));
  assert.equal(a.length, 2);                                       // 週會漏記與吃藥各一則
  for (const m of a) assert.doesNotMatch(m.text, /吃藥|部門週會/);
});

test('對話：每天固定時間的例行事存成記憶，不是登記今天一筆行程；心情與有日期的仍照舊', async () => {
  const { classify } = await import('../../ai/local-intent.js');
  const now = new Date(2026, 11, 4, 10);
  for (const s of ['記住我每天晚上9點要吃藥', '我每天早上八點半都會吃降血壓藥', '幫我記住每天下午3點要喝水']) {
    const r = classify(s, now);
    assert.equal(r.intent, 'memory_add', s); assert.equal(r.routine, true);
    assert.ok(parseRoutine(r.memText), s);
  }
  assert.equal(classify('每天晚上9點都好累喔', now).intent, 'feeling');
  assert.equal(classify('明天晚上9點聚餐', now).intent, 'calendar_add');
});
