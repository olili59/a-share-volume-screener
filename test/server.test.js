'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApplication } = require('../server');

function responseWith(payload) {
  return { ok: true, json: async () => payload };
}

test('休市日定时任务跳过筛选且不推送', async (context) => {
  let requests = 0;
  const app = createApplication({
    env: {},
    now: () => new Date('2026-11-27T09:45:00.000Z'),
    fetchImpl: async (url) => {
      requests += 1;
      if (String(url).includes('quotes.sina.cn')) {
        return {
          ok: true,
          text: async () => 'var _kl=([{"day":"2026-11-26","open":"3000","close":"3001","high":"3002","low":"2999","volume":"100000"}]);'
        };
      }
      return responseWith({ data: { sh000001: { day: [['2026-11-26', '3000', '3001', '3002', '2999', '100']] } } });
    }
  });
  context.after(() => clearInterval(app.timer));
  await app.scheduledTick();
  assert.equal(app.snapshot().status, 'closed');
  assert.equal(app.snapshot().tradeDate, '2026-11-26');
  assert.equal(app.snapshot().push.status, 'not_required');
  assert.equal(requests, 1);
});

test('未配置飞书时仍完成筛选并显示未配置', async (context) => {
  const app = createApplication({
    env: {},
    now: () => new Date('2026-11-26T09:45:00.000Z'),
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('param') === 'sh000001,day,,,1,') {
        return responseWith({ data: { sh000001: { day: [['2026-11-26', '3000', '3001', '3002', '2999', '100']] } } });
      }
      if (parsed.pathname.includes('/getBoardRankList')) {
        return responseWith({ data: { total: 1, rank_list: [
          { code: 'sh600000', name: '测试股票', zxj: '11', zdf: '10' }
        ] } });
      }
      const history = Array.from({ length: 54 }, (_, index) => [
        `hist-${index}`, '10',
        String(index === 31 ? '10.8' : index === 32 ? '11.2' : '10'),
        '11', '9', '100'
      ]);
      history.push(
        ['2026-11-19', '10', '10', '10', '10', '100'],
        ['2026-11-20', '10', '10', '10', '10', '100'],
        ['2026-11-23', '10', '10', '10', '10', '100'],
        ['2026-11-24', '10', '10', '10', '10', '100'],
        ['2026-11-25', '10', '10', '10', '10', '100'],
        ['2026-11-26', '10', '11', '11', '10', '200']
      );
      return responseWith({ data: { sh600000: { day: history } } });
    }
  });
  context.after(() => clearInterval(app.timer));
  await app.scheduledTick();
  assert.equal(app.snapshot().status, 'success');
  assert.equal(app.snapshot().results.length, 1);
  assert.equal(app.snapshot().push.status, 'not_configured');
});

test('盘中手动刷新不筛选，避免使用不完整成交量', async (context) => {
  const app = createApplication({
    env: {},
    now: () => new Date('2026-11-26T02:00:00.000Z'),
    fetchImpl: async () => responseWith({
      data: { sh000001: { day: [['2026-11-26', '3000', '3001', '3002', '2999', '100']] } }
    })
  });
  context.after(() => clearInterval(app.timer));
  const result = await app.runPipeline({ push: false });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(app.snapshot().status, 'closed');
  assert.equal(app.snapshot().results.length, 0);
  assert.match(app.snapshot().error, /尚未收盘/);
});

test('休市日手动筛选按最近交易日执行', async (context) => {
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
  const app = createApplication({
    env: {},
    store,
    now: () => new Date('2026-11-28T10:00:00.000Z'),
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('param') === 'sh000001,day,,,1,') {
        return responseWith({ data: { sh000001: { day: [['2026-11-26', '3000', '3001', '3002', '2999', '100']] } } });
      }
      if (parsed.pathname.includes('/getBoardRankList')) {
        return responseWith({ data: { total: 1, rank_list: [
          { code: 'sh600000', name: '测试股票', zxj: '11', zdf: '10' }
        ] } });
      }
      const history = Array.from({ length: 54 }, (_, index) => [
        `hist-${index}`, '10',
        String(index === 31 ? '10.8' : index === 32 ? '11.2' : '10'),
        '11', '9', '100'
      ]);
      history.push(
        ['2026-11-19', '10', '10', '10', '10', '100'],
        ['2026-11-20', '10', '10', '10', '10', '100'],
        ['2026-11-23', '10', '10', '10', '10', '100'],
        ['2026-11-24', '10', '10', '10', '10', '100'],
        ['2026-11-25', '10', '10', '10', '10', '100'],
        ['2026-11-26', '10', '11', '11', '10', '200']
      );
      return responseWith({ data: { sh600000: { day: history } } });
    }
  });
  context.after(() => clearInterval(app.timer));
  const result = await app.runPipeline({ push: false, manual: true });
  assert.equal(result.ok, true);
  assert.equal(result.skipped, undefined);
  assert.equal(app.snapshot().status, 'success');
  assert.equal(app.snapshot().tradeDate, '2026-11-26');
  assert.equal(app.snapshot().results.length, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].tradeDate, '2026-11-26');
  assert.equal(app.snapshot().archive.status, 'saved');
});

test('日K接口返回OHLCV并拒绝非主板代码', async (context) => {
  const app = createApplication({
    env: {},
    fetchImpl: async () => responseWith({ data: { sh600000: { day: [
      ['2026-11-24', '10', '10.5', '10.6', '9.9', '1000'],
      ['2026-11-25', '10.5', '11', '11.2', '10.4', '2000']
    ] } } })
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => {
    clearInterval(app.timer);
    app.server.close();
  });
  const { port } = app.server.address();

  const success = await fetch(`http://127.0.0.1:${port}/api/kline?code=600000`);
  const payload = await success.json();
  assert.equal(success.status, 200);
  assert.equal(payload.klines.length, 2);
  assert.equal(payload.klines[1].close, 11);
  assert.equal(payload.weekly.length, 1);
  assert.equal(payload.weekly[0].volume, 3000);

  const rejected = await fetch(`http://127.0.0.1:${port}/api/kline?code=300001`);
  assert.equal(rejected.status, 400);
});

test('周六17:45不执行定时任务', async (context) => {
  let requests = 0;
  const app = createApplication({
    env: { FEISHU_WEBHOOK_URL: 'https://example.invalid/webhook' },
    now: () => new Date('2026-11-28T09:45:00.000Z'),
    fetchImpl: async () => {
      requests += 1;
      return responseWith({ data: { sh000001: { day: [['2026-11-27', '3000', '3001', '3002', '2999', '100']] } } });
    }
  });
  context.after(() => clearInterval(app.timer));
  await app.scheduledTick();
  assert.equal(app.snapshot().status, 'idle');
  assert.equal(requests, 0);
});

test('定时推送在当日行情未生成时保持休市不推送', async (context) => {
  const app = createApplication({
    env: { FEISHU_WEBHOOK_URL: 'https://example.invalid/webhook' },
    now: () => new Date('2026-11-26T09:45:00.000Z'),
    fetchImpl: async () => responseWith({ data: { sh000001: { day: [['2026-11-25', '3000', '3001', '3002', '2999', '100']] } } })
  });
  context.after(() => clearInterval(app.timer));
  await app.scheduledTick();
  assert.equal(app.snapshot().status, 'closed');
  assert.equal(app.snapshot().push.status, 'not_required');
});

function catchUpFixture() {
  return async (url) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get('param') === 'sh000001,day,,,1,') {
      return responseWith({ data: { sh000001: { day: [['2026-11-27', '3000', '3001', '3002', '2999', '100']] } } });
    }
    if (parsed.pathname.includes('/getBoardRankList')) {
      return responseWith({ data: { total: 1, rank_list: [
        { code: 'sh600000', name: '测试股票', zxj: '11', zdf: '10' }
      ] } });
    }
    const history = Array.from({ length: 54 }, (_, index) => [
      `hist-${index}`, '10',
      String(index === 31 ? '10.8' : index === 32 ? '11.2' : '10'),
      '11', '9', '100'
    ]);
    history.push(
      ['2026-11-20', '10', '10', '10', '10', '100'],
      ['2026-11-23', '10', '10', '10', '10', '100'],
      ['2026-11-24', '10', '10', '10', '10', '100'],
      ['2026-11-25', '10', '10', '10', '10', '100'],
      ['2026-11-26', '10', '10', '10', '10', '100'],
      ['2026-11-27', '10', '11', '11', '10', '200']
    );
    return responseWith({ data: { sh600000: { day: history } } });
  };
}

test('过推送窗口后唤醒仍会补跑当日筛选并存档', async (context) => {
  const saved = [];
  const store = {
    save: async (record) => { saved.push(record); },
    read: async () => { const error = new Error('该交易日暂无存档'); error.code = 'ENOENT'; throw error; },
    list: async () => [],
    supportsImages: false
  };
  const app = createApplication({
    env: {},
    store,
    now: () => new Date('2026-11-27T10:50:00.000Z'),
    fetchImpl: catchUpFixture()
  });
  context.after(() => clearInterval(app.timer));
  await app.scheduledTick();
  assert.equal(app.snapshot().status, 'success');
  assert.equal(app.snapshot().tradeDate, '2026-11-27');
  assert.equal(app.snapshot().results.length, 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].tradeDate, '2026-11-27');
});

test('当日已有存档时唤醒不再重复补跑', async (context) => {
  let requests = 0;
  const store = {
    save: async () => {},
    read: async () => ({ tradeDate: '2026-11-27', results: [] }),
    list: async () => ['2026-11-27'],
    supportsImages: false
  };
  const app = createApplication({
    env: { FEISHU_WEBHOOK_URL: 'https://example.invalid/webhook' },
    store,
    now: () => new Date('2026-11-27T10:50:00.000Z'),
    fetchImpl: async () => { requests += 1; return responseWith({}); }
  });
  context.after(() => clearInterval(app.timer));
  await app.scheduledTick();
  assert.equal(requests, 0);
  assert.equal(app.snapshot().status, 'idle');
});

test('cron 触发接口：未配置密钥返回503，密钥错误返回403', async (context) => {
  const app = createApplication({ env: {} });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => { clearInterval(app.timer); app.server.close(); });
  const { port } = app.server.address();

  const noKey = await fetch(`http://127.0.0.1:${port}/api/cron/push?key=whatever`, { method: 'POST' });
  assert.equal(noKey.status, 503);

  const withKeyApp = createApplication({ env: { TRIGGER_KEY: 'right-key' } });
  await new Promise((resolve) => withKeyApp.server.listen(0, '127.0.0.1', resolve));
  context.after(() => { clearInterval(withKeyApp.timer); withKeyApp.server.close(); });
  const { port: port2 } = withKeyApp.server.address();

  const wrong = await fetch(`http://127.0.0.1:${port2}/api/cron/push?key=bad`, { method: 'POST' });
  assert.equal(wrong.status, 403);
});

test('cron 触发接口：当日已存档时跳过且不重复推送', async (context) => {
  let requests = 0;
  const store = {
    save: async () => {},
    read: async () => ({ tradeDate: '2026-11-27', results: [] }),
    list: async () => ['2026-11-27'],
    supportsImages: false
  };
  const app = createApplication({
    env: { TRIGGER_KEY: 'right-key', FEISHU_WEBHOOK_URL: 'https://example.invalid/webhook' },
    store,
    now: () => new Date('2026-11-27T10:50:00.000Z'),
    fetchImpl: async () => { requests += 1; return responseWith({}); }
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => { clearInterval(app.timer); app.server.close(); });
  const { port } = app.server.address();

  const res = await fetch(`http://127.0.0.1:${port}/api/cron/push?key=right-key`, { method: 'POST' });
  const payload = await res.json();
  assert.equal(res.status, 200);
  assert.equal(payload.skipped, '今日已存档');
  assert.equal(requests, 0);
});
