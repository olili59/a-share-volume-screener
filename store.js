'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function createStore(directory) {
  const preferred = directory;
  let actualDir = null;
  let resolved = false;

  async function resolveDir() {
    if (resolved) return actualDir;
    const candidates = [preferred, path.join(os.tmpdir(), 'robotchoose-data')];
    for (const candidate of candidates) {
      try {
        await fs.mkdir(candidate, { recursive: true });
        const probe = path.join(candidate, '.write-probe');
        await fs.writeFile(probe, '');
        await fs.unlink(probe);
        actualDir = candidate;
        resolved = true;
        if (candidate !== preferred) {
          console.warn(`[存档] 首选目录不可写（${preferred}），回退到临时目录：${candidate}`);
        }
        return actualDir;
      } catch (error) {
        // 当前候选不可用，尝试下一个
      }
    }
    // 全部失败：使用首选目录，让后续读写抛出清晰错误
    actualDir = preferred;
    resolved = true;
    return actualDir;
  }

  function fileFor(date) {
    return path.join(actualDir, `${date}.json`);
  }

  async function save(record) {
    const date = String(record?.tradeDate || '');
    if (!DATE_PATTERN.test(date)) throw new Error('交易日期格式不合法');
    await resolveDir();
    await fs.writeFile(fileFor(date), JSON.stringify(record), 'utf8');
  }

  async function read(date) {
    if (!DATE_PATTERN.test(String(date))) throw new Error('交易日期格式不合法');
    await resolveDir();
    const text = await fs.readFile(fileFor(date), 'utf8');
    return JSON.parse(text);
  }

  async function list() {
    try {
      await resolveDir();
      const names = await fs.readdir(actualDir);
      return names
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.slice(0, -5))
        .filter((date) => DATE_PATTERN.test(date))
        .sort()
        .reverse();
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  return { save, read, list };
}

module.exports = { createStore };
