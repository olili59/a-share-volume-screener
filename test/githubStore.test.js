'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGithubStore } = require('../githubStore');

function b64(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

function mockFetch(calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const path = new URL(String(url)).pathname;
    const method = (init.method || 'GET').toUpperCase();
    const isDir = path.endsWith('/archive') || path.endsWith('/archive/');

    if (method === 'GET' && isDir) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([
          { name: '2026-11-27.json' },
          { name: '2026-11-26.json' },
          { name: 'README.md' }
        ])
      };
    }
    if (method === 'GET') {
      if (path.includes('/2026-11-27.json')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            sha: 'existing-sha',
            content: b64({ tradeDate: '2026-11-27', results: [{ code: '600000' }] }),
            encoding: 'base64'
          })
        };
      }
      return { ok: false, status: 404, text: async () => JSON.stringify({ message: 'Not Found' }) };
    }
    if (method === 'PUT') {
      return { ok: true, status: 200, text: async () => JSON.stringify({ content: { sha: 'new-sha' } }) };
    }
    return { ok: false, status: 500, text: async () => JSON.stringify({ message: 'unexpected' }) };
  };
}

function makeStore(calls) {
  return createGithubStore({
    token: 'ghp_test',
    repo: 'olili59/a-share-volume-screener',
    branch: 'main',
    dir: 'archive',
    fetchImpl: mockFetch(calls)
  });
}

test('save 新建文件时不带 sha，更新时带 sha', async () => {
  const calls = [];
  const store = makeStore(calls);

  // 新建：GET 返回 404 → 无 sha
  await store.save({ tradeDate: '2026-11-28', results: [] });
  let put = calls.find((c) => c.init.method === 'PUT');
  assert.ok(put, '应有 PUT 请求');
  let body = JSON.parse(put.init.body);
  assert.equal(body.message, '存档 2026-11-28');
  assert.equal(body.branch, 'main');
  assert.equal(body.sha, undefined, '新建不应带 sha');
  assert.equal(Buffer.from(body.content, 'base64').toString('utf8'), JSON.stringify({ tradeDate: '2026-11-28', results: [] }));

  // 更新：GET 返回 existing-sha
  calls.length = 0;
  await store.save({ tradeDate: '2026-11-27', results: [] });
  put = calls.find((c) => c.init.method === 'PUT');
  body = JSON.parse(put.init.body);
  assert.equal(body.sha, 'existing-sha', '更新应带 sha');

  // URL 指向正确仓库与路径
  assert.match(put.url, /\/repos\/olili59\/a-share-volume-screener\/contents\/archive\/2026-11-27\.json/);
  assert.match(put.url, /ref=main/);
});

test('read 解码 base64 返回记录', async () => {
  const store = makeStore([]);
  const record = await store.read('2026-11-27');
  assert.equal(record.tradeDate, '2026-11-27');
  assert.equal(record.results[0].code, '600000');
});

test('read 缺失文件抛出 ENOENT', async () => {
  const store = makeStore([]);
  await assert.rejects(store.read('2026-04-04'), (error) => error.code === 'ENOENT');
});

test('list 返回倒序排列的日期列表', async () => {
  const store = makeStore([]);
  assert.deepEqual(await store.list(), ['2026-11-27', '2026-11-26']);
});

test('list 目录 404 返回空数组', async () => {
  const calls = [];
  const store = createGithubStore({
    token: 't', repo: 'a/b', fetchImpl: async () => ({ ok: false, status: 404, text: async () => '{}' })
  });
  assert.deepEqual(await store.list(), []);
});

test('非法日期拒绝读写', async () => {
  const store = makeStore([]);
  await assert.rejects(store.save({ tradeDate: '../evil' }), /日期格式/);
  await assert.rejects(store.read('2026/11/27'), /日期格式/);
});

test('缺少 token 或 repo 时抛出配置错误', () => {
  assert.throws(() => createGithubStore({ token: 't' }), /repo/);
  assert.throws(() => createGithubStore({ repo: 'a/b' }), /token/);
  assert.throws(() => createGithubStore({ token: 't', repo: 'badformat' }), /owner\/name/);
});

test('鉴权头携带 Bearer token 与 GitHub API 版本', async () => {
  const calls = [];
  const store = makeStore(calls);
  await store.list();
  const get = calls[0];
  assert.equal(get.init.headers.Authorization, 'Bearer ghp_test');
  assert.equal(get.init.headers.Accept, 'application/vnd.github+json');
  assert.equal(get.init.headers['X-GitHub-Api-Version'], '2022-11-28');
});
