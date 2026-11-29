'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMessages, createSignature, sendReport } = require('../feishu');

function stocks(count) {
  return Array.from({ length: count }, (_, index) => ({
    code: `6000${String(index).padStart(2, '0')}`,
    name: `鑲＄エ${index + 1}`,
    close: 10.5,
    changePercent: 2.5,
    volumeRatio: 2.5,
    volume: 20000
  }));
}

test('鑲＄エ娑堟伅涓哄崟琛岋細鏃ユ湡 锝?鏁伴噺 锝?浠ｇ爜鍚嶇О锛岀┖缁撴灉涔熸湁閫氱煡', () => {
  const messages = createMessages('2026-11-26', stocks(21));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^2026-11-26 锝?21 鍙?锝?/);
  assert.match(messages[0], /600000 鑲＄エ1/);
  assert.match(messages[0], /600020 鑲＄エ21/);

  const empty = createMessages('2026-11-26', []);
  assert.equal(empty.length, 1);
  assert.match(empty[0], /^2026-11-26 锝?0 鍙?锝?浠婃棩鏃犵鍚堟潯浠剁殑鑲＄エ銆?/);
});

test('娑堟伅浠呬繚鐣欎氦鏄撴棩鏈熴€佸叆閫夋暟閲忋€佷唬鐮佸拰鍚嶇О', () => {
  const messages = createMessages('2026-11-26', stocks(3));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /2026-11-26 锝?3 鍙?);
  assert.match(messages[0], /600000 鑲＄エ1 锝?600001 鑲＄エ2 锝?600002 鑲＄エ3/);
  assert.doesNotMatch(messages[0], /娑ㄥ箙/);
  assert.doesNotMatch(messages[0], /閲忔瘮/);
  assert.doesNotMatch(messages[0], /鏀剁洏/);
  assert.doesNotMatch(messages[0], /鎴愪氦棰?);
  assert.doesNotMatch(messages[0], /鎶曡祫寤鸿/);
});

test('鍔犵浣跨敤绉掔骇鏃堕棿鎴冲苟鍙戦€佺鍚?, async () => {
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

test('鍚屼竴浜ゆ槗鏃ュ幓閲嶏紝閲嶈瘯涓嶄細閲嶅鍙戦€?, async () => {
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
  assert.equal(first.sent, 1);
  assert.equal(second.sent, 0);
  assert.equal(second.skipped, 1);
  assert.equal(calls, 1);
});

test('鏈厤缃甒ebhook鏃舵槑纭檷绾э紝涓嶅彂璧疯姹?, async () => {
  let called = false;
  const result = await sendReport({
    tradeDate: '2026-11-26',
    results: [],
    fetchImpl: async () => { called = true; }
  });
  assert.equal(result.configured, false);
  assert.equal(called, false);
});

test('鎻愪緵浜ら泦姹囨€绘椂杩藉姞涓€鏉℃眹鎬绘秷鎭紙鏃犻澶栨爣棰橈級', () => {
  const summary = '2026-11-26-1锛?00000 鑲＄エ1\n2026-11-26-2锛氭棤';
  const messages = createMessages('2026-11-26', stocks(3), summary);
  assert.equal(messages.length, 2);
  assert.equal(messages[1], summary);
  assert.doesNotMatch(messages[1], /鍓?浜ゆ槗鏃ヤ氦闆?);
});

test('浜ら泦姹囨€讳负绌哄瓧绗︿覆鎴栨湭鎻愪緵鏃朵笉杩藉姞娑堟伅', () => {
  assert.equal(createMessages('2026-11-26', stocks(1), '').length, 1);
  assert.equal(createMessages('2026-11-26', stocks(1)).length, 1);
});

test('鎺ㄩ€佹椂浜ら泦姹囨€讳綔涓洪澶栨秷鎭彂閫佸苟鍙備笌鍘婚噸', async () => {
  const bodies = [];
  const sentKeys = new Set();
  const fetchImpl = async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ code: 0 }) };
  };
  const summary = '2026-11-26-1锛?00000 鑲＄エ1\n2026-11-26-2锛氭棤';
  const options = {
    tradeDate: '2026-11-26',
    results: stocks(1),
    webhookUrl: 'https://example.invalid/webhook',
    fetchImpl,
    sentKeys,
    overlapSummary: summary
  };
  const first = await sendReport(options);
  const second = await sendReport(options);
  assert.equal(first.sent, 2);
  assert.equal(second.sent, 0);
  assert.equal(second.skipped, 2);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].content.text, summary);
});
