'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  computeMovingAverages,
  evaluateKlines,
  fetchIndustries,
  findConsecutiveRiseSegments,
  hasConsecutiveRise,
  fetchDailyKlines,
  isMainBoardStock,
  isStStock,
  screenMarket,
  shanghaiDate,
  shanghaiTime,
  toWeeklyKlines
} = require('../screener');

const dates = ['2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];

function makeKlines({ currentVolume = 200, currentClose = 11, previousClose = 10 } = {}) {
  return dates.map((date, index) => {
    const close = index === 4 ? previousClose : index === 5 ? currentClose : 10;
    const volume = index === 5 ? currentVolume : 100;
    return `${date},10,${close},11,9,${volume},100000,0,0,0,0`;
  });
}

test('5/10/30/60日均线按收盘价滚动窗口计算', () => {
  const klines = Array.from({ length: 60 }, (_, index) => ({
    date: `2026-08-${index + 1}`,
    close: index + 1,
    volume: 100
  }));
  assert.deepEqual(computeMovingAverages(klines), { ma5: 58, ma10: 55.5, ma30: 45.5, ma60: 30.5 });
  assert.deepEqual(
    computeMovingAverages(klines.slice(0, 20)),
    { ma5: 18, ma10: 15.5, ma30: null, ma60: null }
  );
});

function longHistory(options = {}) {
  const rows = [];
  for (let index = 0; index < 54; index += 1) {
    const close = index === 31 ? 10.8 : index === 32 ? 11.2 : 10;
    rows.push(`hist-${index},10,${close},11,9,100,0,0,0,0`);
  }
  rows.push(...makeKlines(options));
  return rows;
}

test('前6至50日出现连涨累计超10%才算满足', () => {
  const rows = Array.from({ length: 60 }, () => ({ close: 10 }));
  rows[30] = { close: 10.8 };
  rows[31] = { close: 11.1 };
  assert.equal(hasConsecutiveRise(rows), true);
  const segments = findConsecutiveRiseSegments(rows);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].start, 30);
  assert.equal(segments[0].end, 31);
  assert.ok(Math.abs(segments[0].gain - 0.11) < 1e-9);

  const singleDay = Array.from({ length: 60 }, () => ({ close: 10 }));
  singleDay[30] = { close: 11.2 };
  singleDay[31] = { close: 11.1 };
  assert.equal(hasConsecutiveRise(singleDay), false);

  const recentOnly = Array.from({ length: 60 }, () => ({ close: 10 }));
  recentOnly[56] = { close: 10.8 };
  recentOnly[57] = { close: 11.2 };
  assert.equal(hasConsecutiveRise(recentOnly), false);
});

test('成交量恰好为前5日均量2倍且收涨时入选', () => {
  const result = evaluateKlines(makeKlines(), '2026-11-26');
  assert.equal(result.volumeRatio, 2);
  assert.equal(result.averageVolume, 100);
  assert.equal(result.averageClose, 10);
  assert.equal(result.changePercent, 10);
});

test('收盘价低于前5个交易日均价时不入选', () => {
  const previousCloses = [10, 13, 14, 15, 11];
  const klines = dates.map((date, index) => {
    const close = index < 5 ? previousCloses[index] : 12;
    const volume = index === 5 ? 300 : 100;
    return `${date},10,${close},15,9,${volume},100000,0,0,0,0`;
  });
  assert.equal(evaluateKlines(klines, '2026-11-26'), null);
});

test('收盘价高于前5个交易日均价且收涨时入选', () => {
  const previousCloses = [10, 13, 14, 15, 11];
  const klines = dates.map((date, index) => {
    const close = index < 5 ? previousCloses[index] : 13;
    const volume = index === 5 ? 300 : 100;
    return `${date},10,${close},15,9,${volume},100000,0,0,0,0`;
  });
  const result = evaluateKlines(klines, '2026-11-26');
  assert.equal(result.averageClose, 12.6);
  assert.equal(result.close, 13);
});

test('连续两日涨停（连板）时不入选', () => {
  const closes = [9, 10, 11, 12.1, 13.31, 14.64];
  const klines = dates.map((date, index) => {
    const volume = index === 5 ? 300 : 100;
    return `${date},10,${closes[index]},15,9,${volume},100000,0,0,0,0`;
  });
  assert.equal(evaluateKlines(klines, '2026-11-26'), null);
});

test('近期出现过连续涨停（今日已开板）也不入选', () => {
  const closes = [9, 10, 11, 12.1, 12.8, 13.2];
  const klines = dates.map((date, index) => {
    const volume = index === 5 ? 300 : 100;
    return `${date},10,${closes[index]},15,9,${volume},100000,0,0,0,0`;
  });
  assert.equal(evaluateKlines(klines, '2026-11-26'), null);
});

test('仅当日首板、近期无连板时仍可入选', () => {
  const closes = [9, 10, 10.4, 10.9, 11, 12.1];
  const klines = dates.map((date, index) => {
    const volume = index === 5 ? 300 : 100;
    return `${date},10,${closes[index]},15,9,${volume},100000,0,0,0,0`;
  });
  const result = evaluateKlines(klines, '2026-11-26');
  assert.equal(result.close, 12.1);
});

test('成交量不足2倍时不入选', () => {
  assert.equal(evaluateKlines(makeKlines({ currentVolume: 199 }), '2026-11-26'), null);
});

test('收盘未上涨时不入选', () => {
  assert.equal(evaluateKlines(makeKlines({ currentClose: 10 }), '2026-11-26'), null);
});

test('不足6根K线或最新日期不是当日时拒绝计算', () => {
  assert.throws(() => evaluateKlines(makeKlines().slice(1), '2026-11-26'), /不完整/);
  assert.throws(() => evaluateKlines(makeKlines(), '2026-11-27'), /不是2026-11-27/);
});

test('主板范围按代码判断，ST按名称单独识别', () => {
  assert.equal(isMainBoardStock({ code: '600000', name: '*ST示例' }), true);
  assert.equal(isMainBoardStock({ code: '002001', name: '示例' }), true);
  assert.equal(isMainBoardStock({ code: '300001', name: '创业板' }), false);
  assert.equal(isMainBoardStock({ code: '688001', name: '科创板' }), false);
  assert.equal(isMainBoardStock({ code: '830001', name: '北交所' }), false);
  assert.equal(isStStock('*ST示例'), true);
  assert.equal(isStStock('ST示例'), true);
  assert.equal(isStStock('S*ST示例'), true);
  assert.equal(isStStock('贵州茅台'), false);
});

test('完整筛选只请求收涨股票的日K', async () => {
  const requestedKlines = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.includes('/getBoardRankList')) {
      return { ok: true, json: async () => ({ data: { total: 4, rank_list: [
        { code: 'sh600000', name: '上涨股票', zxj: '11', zdf: '10', lb: '2.6' },
        { code: 'sz000001', name: '下跌股票', zxj: '9', zdf: '-10', lb: '3.1' },
        { code: 'sh601111', name: '缩量上涨', zxj: '11', zdf: '1', lb: '1.1' },
        { code: 'sh600519', name: '*ST测试', zxj: '11', zdf: '10', lb: '3.2' }
      ] } }) };
    }
    if (parsed.searchParams.has('param')) requestedKlines.push(parsed.searchParams.get('param'));
    return { ok: true, json: async () => ({ data: { sh600000: { day: longHistory().map((line) => line.split(',')) } } }) };
  };

  const report = await screenMarket({ tradeDate: '2026-11-26', fetchImpl });
  assert.deepEqual(requestedKlines, ['sh600000,day,,,60,']);
  assert.equal(report.total, 4);
  assert.equal(report.candidates, 1);
  assert.equal(report.results[0].code, '600000');
  assert.equal(report.results[0].name, '上涨股票');
  assert.equal(report.results[0].maxRisePercent, 12);
});

test('按当日成交额与前5日均总市值之比从高到低排列', async () => {
  const dayRows = longHistory().map((line) => line.split(','));
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.includes('/getBoardRankList')) {
      return { ok: true, json: async () => ({ data: { total: 2, rank_list: [
        { code: 'sh600000', name: '高换手', zxj: '11', zdf: '10', lb: '3', hsl: '22.32', turnover: '200000', zsz: '110000' },
        { code: 'sh601111', name: '低换手', zxj: '11', zdf: '10', lb: '3', hsl: '3.10', turnover: '20000', zsz: '110000' }
      ] } }) };
    }
    const symbol = parsed.searchParams.get('param').split(',')[0];
    return { ok: true, json: async () => ({ data: { [symbol]: { day: dayRows } } }) };
  };

  const report = await screenMarket({ tradeDate: '2026-11-26', fetchImpl });
  assert.deepEqual(report.results.map((item) => item.code), ['600000', '601111']);
  const [first, second] = report.results;
  const expectedCap = 110000 * 100000000 * (10 / 11);
  assert.ok(Math.abs(first.averageMarketCap - expectedCap) < 1);
  assert.ok(Math.abs(first.turnoverToCapRatio - (200000 * 10000 / expectedCap)) < 1e-9);
  assert.ok(first.turnoverToCapRatio > second.turnoverToCapRatio);
  assert.equal(first.turnoverRate, 22.32);
  assert.equal(second.turnoverRate, 3.1);
});

test('行业板块批量查询映射股票代码', async () => {
  const requested = [];
  const fetchImpl = async (url) => {
    requested.push(new URL(url).searchParams.get('secids'));
    return {
      ok: true,
      json: async () => ({ data: { diff: [
        { f12: '603887', f100: '建筑装饰' },
        { f12: '600000', f100: '银行' }
      ] } })
    };
  };
  const industries = await fetchIndustries(['603887', '600000'], { fetchImpl });
  assert.equal(requested[0], '1.603887,1.600000');
  assert.equal(industries.get('603887'), '建筑装饰');
  assert.equal(industries.get('600000'), '银行');
});

test('新浪日K通道解析JSONP并把成交量换成手', async () => {
  const fetchImpl = async (url) => {
    assert.match(String(url), /quotes\.sina\.cn/);
    return {
      ok: true,
      text: async () => 'var _kl=([{"day":"2026-11-26","open":"10.680","high":"10.720","low":"10.530","close":"10.720","volume":"52604103"}]);'
    };
  };
  const rows = await fetchDailyKlines('600000', { fetchImpl, limit: 1 });
  assert.deepEqual(rows[0], {
    date: '2026-11-26',
    open: 10.68,
    close: 10.72,
    high: 10.72,
    low: 10.53,
    volume: 526041.03
  });
});

test('日K序列按OHLCV解析，供图表使用', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ data: { sh600000: { day: [
    ['2026-11-24', '10.0', '10.5', '10.6', '9.9', '1000'],
    ['2026-11-25', '10.5', '11.0', '11.2', '10.4', '2000']
  ] } } }) });
  const rows = await fetchDailyKlines('600000', { fetchImpl, limit: 60 });
  assert.deepEqual(rows[1], {
    date: '2026-11-25',
    open: 10.5,
    close: 11,
    high: 11.2,
    low: 10.4,
    volume: 2000
  });
});

test('日K按自然周聚合成周K', () => {
  const rows = [
    { date: '2026-11-16', open: 10, close: 10.5, high: 10.6, low: 9.9, volume: 100 },
    { date: '2026-11-17', open: 10.5, close: 11, high: 11.2, low: 10.4, volume: 200 },
    { date: '2026-11-20', open: 11, close: 10.8, high: 11.1, low: 10.6, volume: 50 },
    { date: '2026-11-23', open: 10.8, close: 11.5, high: 11.6, low: 10.7, volume: 400 }
  ];
  const weeks = toWeeklyKlines(rows);
  assert.equal(weeks.length, 2);
  assert.deepEqual(weeks[0], {
    date: '2026-11-20', open: 10, close: 10.8, high: 11.2, low: 9.9, volume: 350
  });
  assert.equal(weeks[1].volume, 400);
});

test('北京时间日期与定时窗口不依赖服务器时区', () => {
  const instant = new Date('2026-11-26T09:45:00.000Z');
  assert.equal(shanghaiDate(instant), '2026-11-26');
  assert.deepEqual(shanghaiTime(instant), { minutes: 1065, seconds: 0 });
});
