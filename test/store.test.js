'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createStore } = require('../store');

async function tempStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'screener-store-'));
  return { dir, store: createStore(dir) };
}

test('按交易日期保存、读取并列出存档', async () => {
  const { dir, store } = await tempStore();
  const record = {
    tradeDate: '2026-11-27',
    results: [{ code: '600000', name: '测试股票' }],
    klines: { 600000: { daily: [], weekly: [], segments: [] } }
  };
  await store.save(record);
  await store.save({ tradeDate: '2026-11-26', results: [] });

  assert.deepEqual(await store.list(), ['2026-11-27', '2026-11-26']);
  assert.deepEqual(await store.read('2026-11-27'), record);
  await fs.rm(dir, { recursive: true, force: true });
});

test('非法日期拒绝读写，缺失存档抛出ENOENT', async () => {
  const { dir, store } = await tempStore();
  await assert.rejects(() => store.save({ tradeDate: '../evil' }), /日期格式/);
  await assert.rejects(() => store.read('2026/11/27'), /日期格式/);
  await assert.rejects(() => store.read('2026-01-01'), (error) => error.code === 'ENOENT');
  assert.deepEqual(await store.list(), []);
  await fs.rm(dir, { recursive: true, force: true });
});

test('首选目录不可写时回退到临时目录并正常读写', async () => {
  const blocker = path.join(os.tmpdir(), `screener-blocker-${process.pid}`);
  await fs.writeFile(blocker, 'x');
  const fallback = path.join(os.tmpdir(), 'robotchoose-data');
  try {
    const store = createStore(blocker);
    await store.save({ tradeDate: '2026-11-27', results: [{ code: '600000' }] });
    assert.equal((await store.read('2026-11-27')).results[0].code, '600000');
    assert.deepEqual(await store.list(), ['2026-11-27']);
  } finally {
    await fs.rm(blocker, { force: true });
    await fs.rm(fallback, { recursive: true, force: true });
  }
});
