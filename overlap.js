'use strict';

const { getPreviousTradingDay } = require('./backfill');

/**
 * 计算当日入选股票与前 N 个交易日入选股票的交集，返回 5 行汇总（每行一个偏移）：
 *   2026-11-27-1：002728 特一药业、002949 华阳国际、600499 科达制造
 *   2026-11-27-2：603949 雪龙集团
 *   2026-11-27-3：无
 *   ...
 * 各行以换行连接。`-N` 表示与前 N 个交易日的交集；无交集显示「无」。
 *
 * @param {object} options
 * @param {string} options.tradeDate 当日交易日 YYYY-MM-DD
 * @param {Array<{code:string,name?:string}>} options.results 当日入选股票
 * @param {{read:function}} options.store 存档存储
 * @param {function} [options.fetchImpl] 抓取实现（透传给 getPreviousTradingDay）
 * @param {number} [options.lookbackDays=5] 回溯交易日数量
 * @param {function} [options.getPreviousTradingDayImpl] 可注入的取上一交易日函数（测试用）
 */
async function buildOverlapSummary(options) {
  const {
    tradeDate,
    results = [],
    store,
    fetchImpl,
    lookbackDays = 5,
    getPreviousTradingDayImpl = getPreviousTradingDay
  } = options;

  const today = new Map();
  for (const stock of results) {
    if (stock && stock.code) today.set(stock.code, stock.name || stock.code);
  }

  const lines = [];
  let cursor = tradeDate;
  for (let offset = 1; offset <= lookbackDays; offset += 1) {
    let previous = null;
    try {
      previous = await getPreviousTradingDayImpl(cursor, { fetchImpl });
    } catch (error) {
      previous = null;
    }

    if (!previous) {
      lines.push(`${tradeDate}-${offset}：无`);
      continue;
    }

    let previousResults = [];
    try {
      const record = await store.read(previous);
      previousResults = Array.isArray(record && record.results) ? record.results : [];
    } catch (error) {
      previousResults = [];
    }

    const overlapped = [];
    for (const stock of previousResults) {
      if (stock && stock.code && today.has(stock.code)) {
        overlapped.push(`${stock.code} ${stock.name || today.get(stock.code)}`);
      }
    }
    lines.push(`${tradeDate}-${offset}：${overlapped.length > 0 ? overlapped.join('、') : '无'}`);
    cursor = previous;
  }

  return lines.join('\n');
}

module.exports = { buildOverlapSummary };
