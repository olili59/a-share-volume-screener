'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createFeishuStore } = require('../feishuStore');

function jsonResponse(payload) {
  return { ok: true, json: async () => payload };
}

function createFetch(recordFields) {
  return async (url) => {
    if (String(url).includes('tenant_access_token')) {
      return jsonResponse({ code: 0, tenant_access_token: 'token', expire: 7200 });
    }
    if (String(url).includes('/records')) {
      return jsonResponse({
        code: 0,
        data: {
          items: [{ record_id: 'rec1', fields: recordFields }],
          has_more: false
        }
      });
    }
    throw new Error(`未预期的请求：${url}`);
  };
}

test('读取存档时空数值返回 null 而不是 0', async () => {
  const store = createFeishuStore({
    appId: 'app',
    appSecret: 'secret',
    appToken: 'base',
    tableId: 'table',
    fetchImpl: createFetch({
      交易日期: '2026-11-25',
      代码: '600000',
      名称: '测试股票',
      收盘价: '11',
      当日涨幅: '',
      换手率: '',
      放量倍数: '2',
      收盘价前5日均价: '10',
      近期最大连涨: '',
      成交额占5日均值: '',
      综合分: '',
      板块: ''
    })
  });

  const record = await store.read('2026-11-25');
  assert.equal(record.results.length, 1);
  const stock = record.results[0];
  assert.equal(stock.close, 11);
  assert.equal(stock.changePercent, null);
  assert.equal(stock.turnoverRate, null);
  assert.equal(stock.maxRisePercent, null);
  assert.equal(stock.score, null);
});
