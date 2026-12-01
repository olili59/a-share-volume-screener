'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApplication } = require('../server');

function responseWith(payload) {
  return { ok: true, json: async () => payload };
}

test('浼戝競鏃ュ畾鏃朵换鍔¤烦杩囩瓫閫変笖涓嶆帹閫?, async (context) => {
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

test('鏈厤缃涔︽椂浠嶅畬鎴愮瓫閫夊苟鏄剧ず鏈厤缃?, async (context) => {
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
          { code: 'sh600000', name: '娴嬭瘯鑲＄エ', zxj: '11', zdf: '10' }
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

test('鐩樹腑鎵嬪姩鍒锋柊涓嶇瓫閫夛紝閬垮厤浣跨敤涓嶅畬鏁存垚浜ら噺', async (context) => {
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
  assert.match(app.snapshot().error, /灏氭湭鏀剁洏/);
});

test('浼戝競鏃ユ墜鍔ㄧ瓫閫夋寜鏈€杩戜氦鏄撴棩鎵ц', async (context) => {
  const saved = [];
  const store = {
    save: async (record) => {
      saved.push(record);
    },
    read: async () => {
      const error = new Error('璇ヤ氦鏄撴棩鏆傛棤瀛樻。');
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
          { code: 'sh600000', name: '娴嬭瘯鑲＄エ', zxj: '11', zdf: '10' }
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

test('鏃鎺ュ彛杩斿洖OHLCV骞舵嫆缁濋潪涓绘澘浠ｇ爜', async (context) => {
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

test('鍛ㄥ叚17:45涓嶆墽琛屽畾鏃朵换鍔?, async (context) => {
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

test('瀹氭椂鎺ㄩ€佸湪褰撴棩琛屾儏鏈敓鎴愭椂淇濇寔浼戝競涓嶆帹閫?, async (context) => {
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
        { code: 'sh600000', name: '娴嬭瘯鑲＄エ', zxj: '11', zdf: '10' }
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

test('杩囨帹閫佺獥鍙ｅ悗鍞ら啋浠嶄細琛ヨ窇褰撴棩绛涢€夊苟瀛樻。', async (context) => {
  const saved = [];
  const store = {
    save: async (record) => { saved.push(record); },
    read: async () => { const error = new Error('璇ヤ氦鏄撴棩鏆傛棤瀛樻。'); error.code = 'ENOENT'; throw error; },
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

test('褰撴棩宸叉湁瀛樻。鏃跺敜閱掍笉鍐嶉噸澶嶈ˉ璺?, async (context) => {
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

test('cron 瑙﹀彂鎺ュ彛锛氭湭閰嶇疆瀵嗛挜杩斿洖503锛屽瘑閽ラ敊璇繑鍥?03', async (context) => {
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

test('cron 瑙﹀彂鎺ュ彛锛氬綋鏃ュ凡瀛樻。鏃惰烦杩囦笖涓嶉噸澶嶆帹閫?, async (context) => {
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
  assert.equal(payload.skipped, '浠婃棩宸插瓨妗?);
  assert.equal(requests, 0);
});

test('cron 瑙﹀彂鎺ュ彛锛氬綋鏃ユ棤瀛樻。鏃跺惎鍔?pipeline锛堜笉琚?closed/not_required 鎷︽埅锛?, async (context) => {
  let pipelineStarted = false;
  const store = {
    save: async () => {},
    read: async () => { const e = new Error('not found'); e.code = 'ENOENT'; throw e; },
    list: async () => [],
    supportsImages: false
  };
  const app = createApplication({
    env: { TRIGGER_KEY: 'right-key', FEISHU_WEBHOOK_URL: 'https://example.invalid/webhook' },
    store,
    now: () => new Date('2026-12-02T10:50:00.000Z'),
    fetchImpl: async () => ({ ok: true })
  });
  const snap0 = app.snapshot();
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  context.after(() => { clearInterval(app.timer); app.server.close(); });
  const { port } = app.server.address();

  const res = await fetch(`http://127.0.0.1:${port}/api/cron/push?key=right-key`, { method: 'POST' });
  assert.equal(res.status, 202);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const snap1 = app.snapshot();
  // 搴旇繘鍏?running 鎴?success锛岃€屼笉鏄珛鍗宠 closed/not_required 鎷︽埅
  assert.notEqual(snap1.status, 'closed');
  assert.notEqual(snap1.push.status, 'not_required');
});
