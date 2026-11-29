'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDualStore } = require('../server');

function enoent() {
  const error = new Error('该交易日暂无存档');
  error.code = 'ENOENT';
  return error;
}

function makeStore(overrides = {}) {
  return {
    saved: [],
    readData: {},
    listDates: [],
    supportsImages: false,
    async save(record) { this.saved.push(record); },
    async read(date) {
      if (this.readData[date]) return this.readData[date];
      throw enoent();
    },
    async list() { return this.listDates; },
    ...overrides
  };
}

test('save 同时写入云端与本地，且本地剥离图片字段', async () => {
  const cloud = makeStore();
  const local = makeStore();
  const store = createDualStore(cloud, local);

  const images = { '600000': { daily: { buffer: Buffer.from('x') } } };
  await store.save({ tradeDate: '2026-11-28', results: [{ code: '600000' }], images });

  assert.equal(cloud.saved.length, 1);
  assert.equal(local.saved.length, 1);
  assert.equal(cloud.saved[0].tradeDate, '2026-11-28');
  assert.equal(local.saved[0].tradeDate, '2026-11-28');
  // 云端保留完整记录（含图片），本地 JSON 不存图片 buffer
  assert.ok(cloud.saved[0].images, '云端应保留 images');
  assert.equal(local.saved[0].images, undefined, '本地不应写入 images');
  assert.equal(local.saved[0].results.length, 1);
});

test('云端保存失败时本地仍已落盘', async () => {
  const cloud = makeStore({
    async save() { throw new Error('飞书鉴权失败：21001'); }
  });
  const local = makeStore();
  const store = createDualStore(cloud, local);

  await assert.rejects(
    store.save({ tradeDate: '2026-11-28', results: [] }),
    /21001/
  );
  assert.equal(local.saved.length, 1, '云端失败不应阻止本地落盘');
});

test('read 优先返回云端结果', async () => {
  const cloud = makeStore();
  const local = makeStore();
  cloud.readData['2026-11-28'] = { tradeDate: '2026-11-28', source: 'cloud' };
  local.readData['2026-11-28'] = { tradeDate: '2026-11-28', source: 'local' };
  const store = createDualStore(cloud, local);

  const data = await store.read('2026-11-28');
  assert.equal(data.source, 'cloud');
});

test('read 在云端失败（含非 ENOENT）时回退本地', async () => {
  const cloud = makeStore({
    async read() { throw new Error('飞书鉴权失败：21001'); }
  });
  const local = makeStore();
  local.readData['2026-11-28'] = { tradeDate: '2026-11-28', source: 'local' };
  const store = createDualStore(cloud, local);

  const data = await store.read('2026-11-28');
  assert.equal(data.source, 'local');
});

test('read 两端都缺失时抛出 ENOENT', async () => {
  const cloud = makeStore();
  const local = makeStore();
  const store = createDualStore(cloud, local);

  await assert.rejects(store.read('2026-11-28'), (error) => error.code === 'ENOENT');
});

test('list 合并两端日期并去重倒序，云端异常不影响本地', async () => {
  const cloud = makeStore({
    async list() { throw new Error('飞书鉴权失败：21001'); }
  });
  const local = makeStore();
  local.listDates = ['2026-11-25', '2026-11-27'];
  const store = createDualStore(cloud, local);

  const dates = await store.list();
  assert.deepEqual(dates, ['2026-11-27', '2026-11-25']);
});

test('list 合并去重：云端 2026-11-28 与本地 2026-11-28 只出现一次', async () => {
  const cloud = makeStore();
  const local = makeStore();
  cloud.listDates = ['2026-11-28'];
  local.listDates = ['2026-11-28', '2026-11-26'];
  const store = createDualStore(cloud, local);

  const dates = await store.list();
  assert.deepEqual(dates, ['2026-11-28', '2026-11-26']);
});

test('supportsImages 与 downloadImage 透传云端', async () => {
  let downloaded = null;
  const cloud = makeStore({
    supportsImages: true,
    async downloadImage(token) { downloaded = token; return { buffer: Buffer.from('img') }; }
  });
  const local = makeStore();
  const store = createDualStore(cloud, local);

  assert.equal(store.supportsImages, true);
  assert.equal(typeof store.downloadImage, 'function');
  await store.downloadImage('token-1');
  assert.equal(downloaded, 'token-1');
});
