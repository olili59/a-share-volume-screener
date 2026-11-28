'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApplication } = require('../server');
const { getPreviousTradingDay, screenHistoricalDate } = require('../backfill');

const TRADE_DATE = '2026-11-26';

function jsonResponse(payload) {
  return { ok: true, json: async () => payload };
}

function dateSequence(endDate, count) {
  const end = new Date(`${endDate}T00:00:00Z`);
  const dates = [];
  for (let index = count - 1; index >= 0; index -= 1) {
    dates.push(new Date(end.getTime() - index * 86400000).toISOString().slice(0, 10));
  }
  return dates;
}

function buildStockRows() {
  return dateSequence(TRADE_DATE, 60).map((date, index) => {
    const close = index === 30 ? 10.8 : index === 31 ? 11.2 : index === 59 ? 11 : 10;
    const volume = index === 59 ? 200 : 100;
    const amount = index === 59 ? 220000 : 100000;
    const turnover = index === 59 ? 3.5 : 1;
    return `${date},10,${close},11,9,${volume},${amount},0,0,0,${turnover}`;
  });
}

function indexRows() {
  return ['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']
    .map((date) => `${date},3000,3000,3000,3000,100,100,0,0,0,0`);
}

function createFetch() {
  return async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.includes('/getBoardRankList')) {
      return jsonResponse({
        data: {
          total: 1,
          rank_list: [
            { code: 'sh600000', name: '测试股票', zxj: '11', zdf: '10', hsl: '2', lb: '2', turnover: '20000', zsz: '110' }
          ]
        }
      });
    }
    if (parsed.hostname.includes('push2his.eastmoney.com')) {
      const secid = parsed.searchParams.get('secid');
      return jsonResponse({ data: { klines: secid === '1.000001' ? indexRows() : buildStockRows() } });
    }
    throw new Error(`未预期的请求：${url}`);
  };
}

test('上一交易日取基准日之前最近的一天', async () => {
  const date = await getPreviousTradingDay('2026-11-27', { fetchImpl: createFetch() });
  assert.equal(date, TRADE_DATE);
});

test('历史日期补筛能复算入选结果与关键指标', async () => {
  const report = await screenHistoricalDate(TRADE_DATE, {
    fetchImpl: createFetch(),
    generateImages: false
  });
  assert.equal(report.tradeDate, TRADE_DATE);
  assert.equal(report.results.length, 1);
  const stock = report.results[0];
  assert.equal(stock.code, '600000');
  assert.equal(stock.close, 11);
  assert.ok(Math.abs(stock.maxRisePercent - 12) < 1e-6);
  assert.equal(stock.turnoverRate, 3.5);
  assert.ok(stock.score > 0);
  assert.ok(Array.isArray(report.klines[stock.code].daily));
  assert.ok(report.klines[stock.code].daily.length >= 6);
  assert.equal(report.klines[stock.code].segments.length, 1);
});

test('补筛日期无行情时返回空结果', async () => {
  const fetchImpl = async (url) => {
    const parsed = new URL(String(url));
    if (parsed.pathname.includes('/getBoardRankList')) {
      return jsonResponse({
        data: {
          total: 1,
          rank_list: [
            { code: 'sh600000', name: '测试股票', zxj: '11', zdf: '10', hsl: '2', lb: '2', turnover: '20000', zsz: '110' }
          ]
        }
      });
    }
    return jsonResponse({ data: { klines: ['2026-01-05,10,10,11,9,100,100000,0,0,0,1'] } });
  };
  const report = await screenHistoricalDate(TRADE_DATE, { fetchImpl, generateImages: false });
  assert.equal(report.results.length, 0);
});

test('补筛接口在无存档时后台补筛并保存', async (context) => {
  const saved = [];
  const store = {
    save: async (record) => {
      saved.push(record);
    },
    read: async () => {
      const error = new Error('该交易日暂无存档');
      error.code = 'ENOENT';
      throw error;
    },
    list: async () => [],
    supportsImages: false
  };
  const app = createApplication({ env: {}, store, fetchImpl: createFetch() });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => {
    clearInterval(app.timer);
    app.server.close();
  });
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  const previous = await fetch(`${base}/api/trading-days/previous?before=2026-11-27`);
  assert.equal(previous.status, 200);
  assert.equal((await previous.json()).date, TRADE_DATE);

  const response = await fetch(`${base}/api/history/backfill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: TRADE_DATE })
  });
  assert.equal(response.status, 202);
  assert.equal((await response.json()).accepted, true);

  let job = { status: 'idle' };
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    job = await (await fetch(`${base}/api/backfill/status`)).json();
    if (job.status !== 'running' && job.status !== 'idle') break;
  }
  assert.equal(job.status, 'success');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].tradeDate, TRADE_DATE);
  assert.equal(saved[0].results.length, 1);
});

test('存档不可用时仍能现场筛选并返回结果与K线', async (context) => {
  const store = {
    save: async () => {
      throw new Error('飞书鉴权失败');
    },
    read: async () => {
      throw new Error('飞书鉴权失败');
    },
    list: async () => {
      throw new Error('飞书鉴权失败');
    },
    supportsImages: false
  };
  const app = createApplication({ env: {}, store, fetchImpl: createFetch() });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => {
    clearInterval(app.timer);
    app.server.close();
  });
  const { port } = app.server.address();
  const base = `http://127.0.0.1:${port}`;

  const response = await fetch(`${base}/api/history/backfill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: TRADE_DATE })
  });
  assert.equal(response.status, 202);

  let job = { status: 'idle' };
  for (let attempt = 0; attempt < 100; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    job = await (await fetch(`${base}/api/backfill/status`)).json();
    if (job.status !== 'running' && job.status !== 'idle') break;
  }
  assert.equal(job.status, 'success');
  assert.equal(job.results.length, 1);
  assert.ok(job.klines['600000'].daily.length >= 6);
});

test('补筛接口对已存档日期直接返回 archived', async (context) => {  const store = {
    save: async () => {},
    read: async (date) => ({ tradeDate: date, results: [] }),
    list: async () => [TRADE_DATE],
    supportsImages: false
  };
  const app = createApplication({ env: {}, store, fetchImpl: createFetch() });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => {
    clearInterval(app.timer);
    app.server.close();
  });
  const { port } = app.server.address();
  const response = await fetch(`http://127.0.0.1:${port}/api/history/backfill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: TRADE_DATE })
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).archived, true);
});
