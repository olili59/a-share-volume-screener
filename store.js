'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function createStore(directory) {
  function fileFor(date) {
    return path.join(directory, `${date}.json`);
  }

  async function save(record) {
    const date = String(record?.tradeDate || '');
    if (!DATE_PATTERN.test(date)) throw new Error('交易日期格式不合法');
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(fileFor(date), JSON.stringify(record), 'utf8');
  }

  async function read(date) {
    if (!DATE_PATTERN.test(String(date))) throw new Error('交易日期格式不合法');
    const text = await fs.readFile(fileFor(date), 'utf8');
    return JSON.parse(text);
  }

  async function list() {
    try {
      const names = await fs.readdir(directory);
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
