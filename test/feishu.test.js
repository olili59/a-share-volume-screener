'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMessages, createSignature, sendReport } = require('../feishu');

function stocks(count) {
  return Array.from({ length: count }, (_, index) => ({
    code: `6000${String(index).padStart(2, '0')}`,
    name: `股票${index + 1}`,
    close: 10.5,
    changePercent: 2.5,
    volumeRatio: 2.5,
    volume: 20000
  }));
}

test('飞书消息按20只分批，空结果也有通知', () => {
  const messages = createMessages('2026-11-26', stocks(21));
  assert.equal(messages.length, 2);
  assert.match(messages[0], /批次 1\/2/);
  assert.match(messages[1], /批次 2\/2/);
  assert.equal(createMessages('2026-11-26', []).length, 1);
  assert.match(createMessages('2026-11-26', [])[0], /今日无符合条件/);
});

test('与上一交易日重合的股票单独成一条消息', () => {
  const list = stocks(3);
  const previous = new Set([list[0].code, '600099']);
  const messages = createMessages('2026-11-26', list, 20, previous);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /与上一交易日重合/);
  assert.match(messages[1], new RegExp(list[0].code));
  assert.doesNotMatch(messages[1], new RegExp(list[1].code));
  assert.equal(createMessages('2026-11-26', list, 20, new Set(['600099'])).length, 1);
});

test('加签使用秒级时间戳并发送签名', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    requestBody = JSON.parse(options.body);
    return { ok: true, json: async () => ({ code: 0 }) };
  };
  const now = () => new Date('2026-11-26T09:45:00.000Z');
  await sendReport({
    tradeDate: '2026-11-26',
    results: [],
    webhookUrl: 'https://example.invalid/webhook',
    secret: 'test-secret',
    fetchImpl,
    now
  });
  const timestamp = Math.floor(now().getTime() / 1000);
  assert.equal(requestBody.timestamp, String(timestamp));
  assert.equal(requestBody.sign, createSignature(timestamp, 'test-secret'));
});

test('同一交易日批次去重，重试不会重复发送', async () => {
  let calls = 0;
  const sentKeys = new Set();
  const fetchImpl = async () => {
    calls += 1;
    return { ok: true, json: async () => ({ code: 0 }) };
  };
  const options = {
    tradeDate: '2026-11-26',
    results: stocks(21),
    webhookUrl: 'https://example.invalid/webhook',
    fetchImpl,
    sentKeys
  };
  const first = await sendReport(options);
  const second = await sendReport(options);
  assert.equal(first.sent, 2);
  assert.equal(second.sent, 0);
  assert.equal(second.skipped, 2);
  assert.equal(calls, 2);
});

test('未配置Webhook时明确降级，不发起请求', async () => {
  let called = false;
  const result = await sendReport({
    tradeDate: '2026-11-26',
    results: [],
    fetchImpl: async () => { called = true; }
  });
  assert.equal(result.configured, false);
  assert.equal(called, false);
});
