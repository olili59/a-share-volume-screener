'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOverlapSummary } = require('../overlap');

const PREV_MAP = {
  '2026-11-27': '2026-11-26',
  '2026-11-26': '2026-11-25',
  '2026-11-25': '2026-11-24',
  '2026-11-24': '2026-11-23',
  '2026-11-23': '2026-11-20'
};

async function fakePreviousTradingDay(cursor) {
  const next = PREV_MAP[cursor];
  if (!next) throw new Error('没有更早的交易日');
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

test('计算当日与前5交易日交集，缺失存档显示无', async () => {
  const today = stocks([['600000', '浦发银行'], ['600001', '邯郸钢铁'], ['600002', '齐鲁石化']]);
  const records = {
    '2026-11-26': { results: stocks([['600000', '浦发银行'], ['600003', '东风科技']]) },
    '2026-11-25': { results: stocks([['600001', '邯郸钢铁'], ['600002', '齐鲁石化']]) },
    '2026-11-24': { results: stocks([['600004', '白云机场']]) },
    // 2026-11-23 缺失存档
    '2026-11-20': { results: stocks([['600000', '浦发银行'], ['600001', '邯郸钢铁']]) }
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
      '2026-11-27-1：600000 浦发银行',
      '2026-11-27-2：600001 邯郸钢铁、600002 齐鲁石化',
      '2026-11-27-3：无',
      '2026-11-27-4：无',
      '2026-11-27-5：600000 浦发银行、600001 邯郸钢铁'
    ].join('\n')
  );
});

test('当日无入选股票时全部交集显示无', async () => {
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: [],
    store: makeStore({ '2026-11-26': { results: stocks([['600000', '浦发银行']]) } }),
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });
  assert.equal(
    summary,
    '2026-11-27-1：无\n2026-11-27-2：无\n2026-11-27-3：无\n2026-11-27-4：无\n2026-11-27-5：无'
  );
});

test('取上一交易日失败时该偏移显示无并继续后续计算', async () => {
  let calls = 0;
  const impl = async (cursor) => {
    calls += 1;
    if (cursor === '2026-11-27') throw new Error('日历接口故障');
    return fakePreviousTradingDay(cursor);
  };
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: stocks([['600000', '浦发银行']]),
    store: makeStore({ '2026-11-26': { results: stocks([['600000', '浦发银行']]) } }),
    getPreviousTradingDayImpl: impl
  });
  // 第一次抛错后 cursor 仍为 2026-11-27，后续重复抛错，全部为无
  assert.equal(calls, 5);
  assert.match(summary, /^2026-11-27-1：无\n/);
  assert.match(summary, /\n2026-11-27-5：无$/);
});

test('支持自定义回溯天数', async () => {
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: stocks([['600000', '浦发银行']]),
    store: makeStore({
      '2026-11-26': { results: stocks([['600000', '浦发银行']]) },
      '2026-11-25': { results: stocks([['600000', '浦发银行']]) }
    }),
    lookbackDays: 2,
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });
  assert.equal(summary, '2026-11-27-1：600000 浦发银行\n2026-11-27-2：600000 浦发银行');
});

test('交集结果用 code name 展示，沿用当日名称兜底', async () => {
  const today = stocks([['600000', '浦发银行']]);
  const records = {
    '2026-11-26': { results: [{ code: '600000' }] } // 历史存档缺失名称
  };
  const summary = await buildOverlapSummary({
    tradeDate: '2026-11-27',
    results: today,
    store: makeStore(records),
    getPreviousTradingDayImpl: fakePreviousTradingDay
  });
  assert.match(summary, /2026-11-27-1：600000 浦发银行/);
});
