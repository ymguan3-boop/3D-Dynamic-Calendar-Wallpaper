// 小公主 AI Lite — 定時關心與行程提醒的排程（純邏輯，不碰畫面；桌布與 Node 測試共用）
//   care.tick(cfg, events, now) → [{ kind:'remind'|'care', key, text, emotion, gesture }]
//   cfg = { every: 分鐘(0=關，-1=自訂時段 slots), slots:[{from,to,times}], chatHours:[24], before: 行程前幾分鐘提醒(0=關), dnd, remindInDnd, quiet: 23–07 不主動關心, callMe, onPhone }
// 規則：
//   行程提醒：當天有時間的行程，在「開始前 before 分鐘」那一刻提醒；桌布晚開或電腦剛睡醒，只要行程還沒開始就補提醒一次。
//             勿擾時只有勾選「勿擾時仍提醒行程」才提醒；睡眠時段不擋（是你自己排的行程）。
//   定時關心：距離上一次關心滿 every 分鐘；勿擾、睡眠時段、正在跟小公主講電話時不關心（講完電話重新計時）。
(function (root) {
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const inQuiet = h => h >= 23 || h < 7;
  // 小公主把使用者當男朋友：好奇他的事、想多了解他，順便關心他（點她就能接著聊）
  const LINES = {
    morning: ['早安～你今天早餐吃了什麼呀？我好想知道喔！', '昨天晚上睡得好嗎？有沒有夢到我呀？', '今天有什麼計畫嗎？偷偷跟我說嘛～', '早上的你在忙什麼呢？忙完記得來找我喔。'],
    noon: ['中午了！你午餐想吃什麼呀？不可以不吃喔！', '午餐吃了沒？吃了什麼好吃的，跟我分享一下嘛～', '上午辛苦了，有沒有發生什麼有趣的事？'],
    afternoon: ['你現在在忙什麼呀？我好好奇喔！', '工作一陣子了，起來伸個懶腰、喝口水，再跟我說說你在做什麼好不好？', '下午會不會想睡覺？你最喜歡喝什麼提神呀？', '今天工作順利嗎？有沒有人欺負你？', '我在星球上想你耶，你在想什麼呢？'],
    evening: ['下班了嗎？今天過得怎麼樣，跟我說說嘛～', '晚餐吃了嗎？吃什麼呀？', '今天最開心的一件事是什麼？我想聽！'],
    night: ['這麼晚了你還在忙嗎？要早點休息喔，明天再跟我說今天的事。']
  };
  function partOf(h, m) {
    const t = h * 60 + m;
    if (t < 11 * 60) return 'morning';
    if (t < 13 * 60 + 30) return 'noon';
    if (t < 17 * 60 + 30) return 'afternoon';
    if (t < 21 * 60) return 'evening';
    return 'night';
  }
  function describe(hm) {
    const [h, m] = hm.split(':').map(Number);
    const p = h < 5 ? '凌晨' : h < 12 ? '上午' : h === 12 ? '中午' : h < 18 ? '下午' : '晚上';
    return `${p} ${h % 12 === 0 ? 12 : h % 12}:${pad(m)}`;
  }
  const atMin = (now, hm) => { const [h, m] = hm.split(':').map(Number); return new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime(); };
  // 「自訂」的問候時段：使用者說過的時段優先；沒說過就用他最常來聊天的時間（至少來過 3 次的前 3 個小時）；都沒有就早、中、晚各一次
  const DEFAULT_SLOTS = [{ from: '09:00', to: '10:00', times: 1 }, { from: '12:00', to: '13:00', times: 1 }, { from: '19:00', to: '20:30', times: 1 }];
  function careSlots(cfg) {
    const ok = sl => sl && /^\d{2}:\d{2}$/.test(sl.from) && /^\d{2}:\d{2}$/.test(sl.to) && sl.from < sl.to;
    if (Array.isArray(cfg.slots) && cfg.slots.filter(ok).length) return cfg.slots.filter(ok);
    const hours = Array.isArray(cfg.chatHours) ? cfg.chatHours : [];
    const learned = hours.map((n, h) => ({ h, n: Number(n) || 0 })).filter(x => x.n >= 3 && !inQuiet(x.h)).sort((a, b) => b.n - a.n).slice(0, 3)
      .sort((a, b) => a.h - b.h).map(x => ({ from: pad(x.h) + ':00', to: pad(x.h) + ':50', times: 1, learned: true }));
    return learned.length ? learned : DEFAULT_SLOTS;
  }
  function createCare(state = {}) {
    const s = { lastCare: state.lastCare || 0, reminded: Object.assign({}, state.reminded || {}), lineIdx: state.lineIdx || 0, phoneWas: false };
    function tick(cfg, events, now) {
      const out = [], t = now.getTime(), today = ymd(now);
      const name = cfg.callMe ? cfg.callMe + '，' : '';
      // 舊的提醒紀錄只留兩天
      for (const k of Object.keys(s.reminded)) if (t - s.reminded[k] > 2 * 864e5) delete s.reminded[k];
      // ---- 行程提醒 ----
      if (cfg.before > 0 && (!cfg.dnd || cfg.remindInDnd)) {
        for (const e of events || []) {
          if (!e || e.date !== today || !/^\d{2}:\d{2}$/.test(e.time || '')) continue;
          const [h, m] = e.time.split(':').map(Number);
          const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
          const due = start - cfg.before * 60e3;
          const key = `${e.id || e.title}|${e.date}|${e.time}|${cfg.before}`;
          if (t < due || t >= start || s.reminded[key]) continue;
          s.reminded[key] = t;
          const left = Math.max(1, Math.round((start - t) / 60e3));
          const title = cfg.maskTitles ? '行程' : `「${e.title}」`;
          out.push({ kind: 'remind', key, text: `${name}再 ${left} 分鐘（${describe(e.time)}）就是${title}囉，記得準備一下！`, emotion: 'wow', gesture: 'wave' });
        }
      }
      // ---- 主動問候 ----
      if (cfg.onPhone) { s.phoneWas = true; return out; }
      if (s.phoneWas) { s.phoneWas = false; s.lastCare = t; }         // 剛聊完：重新計時
      if (!s.lastCare) s.lastCare = t;                                 // 開機或剛開桌布：從現在開始算
      if (cfg.every === -1) {
        // 自訂：在使用者喜歡的時段裡問候（時段沒說過就照他平常來聊天的時間）
        const slots = careSlots(cfg);
        for (const [i, sl] of slots.entries()) {
          const from = atMin(now, sl.from), to = atMin(now, sl.to);
          const n = Math.max(1, Math.min(6, sl.times | 0 || 1));
          for (let k = 0; k < n; k++) {
            const due = from + (to - from) * (k + 0.5) / n;             // 時段內平均分配
            const key = `slot|${today}|${sl.from}-${sl.to}|${k}/${n}`;
            if (t < due || t > to || s.reminded[key]) continue;
            s.reminded[key] = t;
            if (cfg.dnd || out.length) continue;                       // 勿擾：這一次就跳過
            s.lastCare = t;
            out.push(greet(cfg, events, now, name));
          }
        }
        return out;
      }
      const every = cfg.every > 0 ? Math.max(15, cfg.every) : 0;
      if (every && t - s.lastCare >= every * 60e3) {
        s.lastCare = t;                                                // 被勿擾擋掉的這一次也算過了，不會解除勿擾後一次跳出來
        if (!cfg.dnd && !(cfg.quiet && inQuiet(now.getHours())) && !out.length) out.push(greet(cfg, events, now, name));
      }
      return out;
    }
    // 問候的內容：今天有行程已經結束（開始後超過 1 小時）而且還沒問過，就好奇地問他順不順利；不然照時段問他一件事
    function greet(cfg, events, now, name) {
      const t = now.getTime(), today = ymd(now);
      const done = (events || []).filter(e => e && e.date === today && /^\d{2}:\d{2}$/.test(e.time || '')).map(e => {
        const [h, m] = e.time.split(':').map(Number);
        return { e, start: new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime(), key: `ask|${e.id || e.title}|${e.date}|${e.time}` };
      }).filter(x => t - x.start >= 60 * 60e3 && t - x.start < 8 * 3600e3 && !s.reminded[x.key]).sort((a, b) => b.start - a.start)[0];
      let text;
      if (done) {
        s.reminded[done.key] = t;
        const title = cfg.maskTitles ? '行程' : `「${done.e.title}」`;
        text = [`剛剛的${title}還順利嗎？我好好奇喔，跟我說說嘛～`, `${title}結束了嗎？辛苦了！過程怎麼樣呀？`][s.lineIdx++ % 2];
      } else {
        const lines = LINES[partOf(now.getHours(), now.getMinutes())];
        text = lines[s.lineIdx++ % lines.length];
      }
      return { kind: 'care', key: 'care|' + t, text: name + text, emotion: done ? 'wow' : 'happy', gesture: 'wave' };
    }
    return { tick, state: () => ({ lastCare: s.lastCare, reminded: s.reminded, lineIdx: s.lineIdx }) };
  }
  const api = { createCare, inQuiet, careSlots };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PrincessCare = api;
})(typeof window !== 'undefined' ? window : globalThis);
