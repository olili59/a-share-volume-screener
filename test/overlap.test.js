'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOverlapSummary, compactDate } = require('../overlap');

const PREV_MAP = {
  '2026-11-27': '2026-11-26',
  '2026-11-26': '2026-11-25',
  '2026-11-25': '2026-11-24',
  '2026-11-24': '2026-11-23',
  '2026-11-23': '2026-11-20'
};

async function fakePreviousTradingDay(cursor) {
  const next = PREV_MAP[cursor];
  if (!next) throw new Error('娌℃湁鏇存棭鐨勪氦鏄撴棩');
  return next;
}

function makeStore(records) {
  return {
    async read(date) {
      if (!Object.prototype.hasOwnProperty.call(records, date)) {
        throw Object.assign(new Error(`ENOENT ${date}`), { code: 'ENOENT' });
      }
      return records[date];
    }
  };
}

function stocks(list) {
  return list.map(([code, name]) => ({ code, name }));
}

test('compactDate 鍘绘帀鏃ユ湡涓殑鐭í绾?, () => {
  assert.equal(compactDate('2026-11-27'), '20261127');
});

test('璁＄畻褰撴棩涓庡墠5浜ゆ槗鏃ヤ氦闆嗭紝缂哄け瀛樻。鏄剧ず鏃?, async () => {
  const today = stocks([['600000', '娴﹀彂閾惰'], ['600001', '閭兏閽㈤搧'], ['600002', '榻愰瞾鐭冲寲']]);
  const records = {
    '2026-11-26': { results: stocks([['600000', '娴﹀彂閾惰'], ['600003', '涓滈绉戞妧']]) },
    '2026-11-25': { results: stocks([['600001', '閭兏閽㈤搧'], ['600002', '榻愰瞾鐭冲寲']]) },
    '2026-11-24': { results: stocks([['600004', '鐧戒簯鏈哄満']]) },
    // 2026-11-23 缂哄け瀛樻。
    '2026-11-20': { results: stocks([['600000', '娴﹀彂閾惰'], ['600001', '閭兏閽㈤搧']]) }
  };
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: today,
    store: makeStore(records),
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });

  assert.equal(
    summary,
    [
      '20261127-1锛?00000 娴﹀彂閾惰',
      '20261127-2锛?00001 閭兏閽㈤搧銆?00002 榻愰瞾鐭冲寲',
      '20261127-3锛氭棤',
      '20261127-4锛氭棤',
      '20261127-5锛?00000 娴﹀彂閾惰銆?00001 閭兏閽㈤搧'
    ].join(';')
  );
});

test('褰撴棩鏃犲叆閫夎偂绁ㄦ椂鍏ㄩ儴浜ら泦鏄剧ず鏃?, async () => {
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: [],
    store: makeStore({ '2026-11-26': { results: stocks([['600000', '娴﹀彂閾惰']]) } }),
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });
  assert.equal(
    summary,
    '20261127-1锛氭棤;20261127-2锛氭棤;20261127-3锛氭棤;20261127-4锛氭棤;20261127-5锛氭棤'
  );
});

test('鍙栦笂涓€浜ゆ槗鏃ュけ璐ユ椂璇ュ亸绉绘樉绀烘棤骞剁户缁悗缁绠?, async () => {
  let calls = 0;
  const impl = async (cursor) => {
    calls += 1;
    if (cursor === '2026-11-27') throw new Error('鏃ュ巻鎺ュ彛鏁呴殰');
    return fakePreviousTradingDay(cursor);
  };
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: stocks([['600000', '娴﹀彂閾惰']]),
    store: makeStore({ '2026-11-26': { results: stocks([['600000', '娴﹀彂閾惰']]) } }),
    getPreviousTradingDayImpl: impl
  });
  // 绗竴娆℃姏閿欏悗 cursor 浠嶄负 2026-11-27锛屽悗缁噸澶嶆姏閿欙紝鍏ㄩ儴涓烘棤
  assert.equal(calls, 5);
  assert.match(summary, /^20261127-1锛氭棤;/);
  assert.match(summary, /;20261127-5锛氭棤$/);
});

test('鏀寔鑷畾涔夊洖婧ぉ鏁?, async () => {
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: stocks([['600000', '娴﹀彂閾惰']]),
    store: makeStore({
      '2026-11-26': { results: stocks([['600000', '娴﹀彂閾惰']]) },
      '2026-11-25': { results: stocks([['600000', '娴﹀彂閾惰']]) }
    }),
    lookbackDays: 2,
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });
  assert.equal(summary, '20261127-1锛?00000 娴﹀彂閾惰;20261127-2锛?00000 娴﹀彂閾惰');
});

test('浜ら泦缁撴灉鐢?code name 灞曠ず锛屾部鐢ㄥ綋鏃ュ悕绉板厹搴?, async () => {
  const today = stocks([['600000', '娴﹀彂閾惰']]);
  const records = {
    '2026-11-26': { results: [{ code: '600000' }] } // 鍘嗗彶瀛樻。缂哄け鍚嶇О
  };
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: today,
    store: makeStore(records),
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });
  assert.match(summary, /20261127-1锛?00000 娴﹀彂閾惰/);
});
