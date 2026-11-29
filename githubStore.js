'use strict';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function createGithubStore(options) {
  const {
    token,
    repo,
    branch = 'main',
    dir = 'archive',
    fetchImpl = fetch,
    host = 'https://api.github.com'
  } = options;

  if (!token || !repo) {
    throw new Error('GitHub 存档配置不完整：缺少 token 或 repo');
  }
  const slashIndex = String(repo).indexOf('/');
  if (slashIndex <= 0 || slashIndex === String(repo).length - 1) {
    throw new Error('GitHub repo 格式应为 owner/name');
  }
  const owner = String(repo).slice(0, slashIndex);
  const name = String(repo).slice(slashIndex + 1);
  const cleanDir = String(dir).replace(/^\/+|\/+$/g, '');

  const headers = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28'
  };

  function contentsUrl(path) {
    const query = new URLSearchParams({ ref: branch });
    return `${host}/repos/${owner}/${name}/contents/${path}?${query}`;
  }

  async function request(url, init = {}) {
    const response = await fetchImpl(url, {
      ...init,
      headers: { ...headers, ...(init.headers || {}) }
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      const message = (data && data.message) || `HTTP ${response.status}`;
      const error = new Error(`GitHub 接口失败：${message}`);
      error.status = response.status;
      error.data = data;
      throw error;
    }
    return data;
  }

  async function getExistingSha(filePath) {
    try {
      const data = await request(contentsUrl(filePath));
      return data && data.sha ? data.sha : null;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async function save(record) {
    const date = String(record?.tradeDate || '');
    if (!DATE_PATTERN.test(date)) throw new Error('交易日期格式不合法');
    const filePath = `${cleanDir}/${date}.json`;
    const sha = await getExistingSha(filePath);
    const content = Buffer.from(JSON.stringify(record), 'utf8').toString('base64');
    await request(contentsUrl(filePath), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        message: `存档 ${date}`,
        content,
        branch,
        ...(sha ? { sha } : {})
      })
    });
  }

  async function read(date) {
    if (!DATE_PATTERN.test(String(date))) throw new Error('交易日期格式不合法');
    const filePath = `${cleanDir}/${date}.json`;
    let data;
    try {
      data = await request(contentsUrl(filePath));
    } catch (error) {
      if (error.status === 404) {
        const missing = new Error('该交易日暂无存档');
        missing.code = 'ENOENT';
        throw missing;
      }
      throw error;
    }
    if (!data || !data.content) {
      const missing = new Error('该交易日暂无存档');
      missing.code = 'ENOENT';
      throw missing;
    }
    const json = Buffer.from(data.content, 'base64').toString('utf8');
    return JSON.parse(json);
  }

  async function list() {
    let data;
    try {
      data = await request(contentsUrl(cleanDir));
    } catch (error) {
      if (error.status === 404) return [];
      throw error;
    }
    if (!Array.isArray(data)) return [];
    return data
      .map((item) => item.name)
      .filter((name) => typeof name === 'string' && name.endsWith('.json'))
      .map((name) => name.slice(0, -5))
      .filter((date) => DATE_PATTERN.test(date))
      .sort()
      .reverse();
  }

  return { save, read, list, supportsImages: false };
}

module.exports = { createGithubStore };
