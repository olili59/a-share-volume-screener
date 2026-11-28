'use strict';

const {
  evaluateKlines,
  fetchJson,
  findConsecutiveRiseSegments,
  getMainBoardStocks,
  isStStock,
  klineUrl,
  mapWithConcurrency,
  toWeeklyKlines
} = require('./screener');
const { createChartImages } = require('./chartImage');

const EASTMONEY_KLINE_URL = 'https://push2his.eastmoney.com/api/qt/stock/kline/get';
const EASTMONEY_FIELDS1 = 'f1,f2,f3,f4,f5,f6';
const EASTMONEY_FIELDS2 = 'f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61';
const TENCENT_KLINE_HOSTS = 3;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';

function secidFor(code) {
  return `${code.startsWith('6') ? '1' : '0'}.${code}`;
}

function compactDate(date) {
  return String(date).replaceAll('-', '');
}

function parseEastmoneyRow(line) {
  const fields = String(line).split(',');
  return {
    date: fields[0],
    open: Number(fields[1]),
    close: Number(fields[2]),
    high: Number(fields[3]),
    low: Number(fields[4]),
    volume: Number(fields[5]),
    amount: Number(fields[6]),
    changePercent: Number(fields[8]),
    turnoverRate: Number(fields[10])
  };
}

async function fetchEastmoneyRows(secid, end, lmt, options = {}) {
  const { fetchImpl = fetch, signal } = options;
  const query = new URLSearchParams({
    secid,
    fields1: EASTMONEY_FIELDS1,
    fields2: EASTMONEY_FIELDS2,
    klt: '101',
    fqt: '1',
    end,
    lmt: String(lmt)
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  const onAbort = () => controller.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await fetchImpl(`${EASTMONEY_KLINE_URL}?${query}`, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        Referer: 'https://quote.eastmoney.com/',
        'User-Agent': USER_AGENT
      }
    });
    if (!response.ok) throw new Error(`东财日K返回HTTP ${response.status}`);
    const payload = await response.json();
    const list = payload?.data?.klines;
    if (!Array.isArray(list) || list.length === 0) throw new Error('东财日K为空');
    return list.map(parseEastmoneyRow).filter((row) => row.date && Number.isFinite(row.close));
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function fetchTencentRows(code, limit, options = {}) {
  const { fetchImpl = fetch, signal } = options;
  const symbol = `${code.startsWith('6') ? 'sh' : 'sz'}${code}`;
  let lastError;
  for (let hostIndex = 0; hostIndex < TENCENT_KLINE_HOSTS; hostIndex += 1) {
    try {
      const payload = await fetchJson(klineUrl(secidFor(code), limit, hostIndex), {
        fetchImpl,
        signal,
        retries: 1
      });
      const day = payload?.data?.[symbol]?.day;
      if (Array.isArray(day) && day.length > 0) {
        return day.map((line) => {
          const fields = Array.isArray(line) ? line : String(line).split(',');
          return {
            date: fields[0],
            open: Number(fields[1]),
            close: Number(fields[2]),
            high: Number(fields[3]),
            low: Number(fields[4]),
            volume: Number(fields[5]),
            amount: null,
            changePercent: null,
            turnoverRate: null
          };
        }).filter((row) => row.date && Number.isFinite(row.close));
      }
      lastError = new Error('腾讯日K为空');
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError || new Error('腾讯日K获取失败');
}

async function fetchHistoricalRows(code, tradeDate, options = {}) {
  const { lmt = 120 } = options;
  try {
    return await fetchEastmoneyRows(secidFor(code), compactDate(tradeDate), lmt, options);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    // 东财不可达时降级到腾讯；腾讯只能取最近若干交易日，成交额与换手率由现有股本近似推算
    return fetchTencentRows(code, Math.max(lmt, 320), options);
  }
}

async function fetchTradingDates(options = {}) {
  const { fetchImpl = fetch, signal, lmt = 320 } = options;
  try {
    const rows = await fetchEastmoneyRows('1.000001', '20500101', lmt, { fetchImpl, signal });
    return rows.map((row) => row.date);
  } catch (error) {
    if (signal?.aborted) throw error;
    const payload = await fetchJson(klineUrl('1.000001', lmt, 0), { fetchImpl, signal, retries: 1 });
    const day = payload?.data?.sh000001?.day;
    if (!Array.isArray(day) || day.length === 0) throw new Error('无法获取交易日历');
    return day.map((line) => (Array.isArray(line) ? line[0] : String(line).split(',')[0]));
  }
}

async function getPreviousTradingDay(beforeDate, options = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(beforeDate))) throw new Error('基准日期格式不合法');
  const dates = await fetchTradingDates(options);
  const earlier = dates.filter((date) => date && date < beforeDate).sort();
  if (earlier.length === 0) throw new Error(`没有早于 ${beforeDate} 的交易日数据`);
  return earlier[earlier.length - 1];
}

function buildMetrics(stock, result, target) {
  const shares = stock.marketCap / stock.price;
  const averageMarketCap = shares * result.averageClose;
  const amount = Number.isFinite(target.amount)
    ? target.amount
    : (Number.isFinite(target.volume) ? target.close * target.volume * 100 : null);
  const turnoverRate = Number.isFinite(target.turnoverRate)
    ? target.turnoverRate
    : (Number.isFinite(target.volume) && shares > 0 ? (target.volume * 100) / shares * 100 : null);
  const ratioValid = Number.isFinite(amount) && Number.isFinite(averageMarketCap) && averageMarketCap > 0;
  const turnoverToCapRatio = ratioValid ? amount / averageMarketCap : null;
  const closeToAverageRatio = result.averageClose > 0 ? result.close / result.averageClose : null;
  const score = Number.isFinite(turnoverToCapRatio)
    && Number.isFinite(closeToAverageRatio)
    && Number.isFinite(result.maxRisePercent)
    ? 0.5 * turnoverToCapRatio
      + 0.2 * result.volumeRatio
      + 0.15 * closeToAverageRatio
      + 0.15 * (result.maxRisePercent / 100)
    : null;

  return {
    amount,
    turnoverRate: Number.isFinite(turnoverRate) ? turnoverRate : null,
    averageMarketCap,
    turnoverToCapRatio,
    score: score === null ? null : Number(score.toFixed(4))
  };
}

async function screenHistoricalDate(tradeDate, options = {}) {
  const {
    fetchImpl = fetch,
    signal,
    onProgress,
    concurrency = 8,
    requestDelayMs = 40,
    generateImages = true,
    generateKlines = true,
    lmt = 120
  } = options;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(tradeDate))) throw new Error('交易日期格式不合法');

  const stocks = await getMainBoardStocks({ fetchImpl, signal });
  const universe = stocks.filter((stock) => (
    Number.isFinite(stock.price)
    && stock.price > 0
    && Number.isFinite(stock.marketCap)
    && stock.marketCap > 0
    && !isStStock(stock.name)
  ));
  onProgress?.({ total: stocks.length, candidates: universe.length, completed: 0, matched: 0 });

  let completed = 0;
  let matched = 0;
  const rowsByCode = new Map();
  const segmentsByCode = new Map();

  const outcomes = await mapWithConcurrency(universe, concurrency, async (stock) => {
    if (signal?.aborted) throw new Error('历史筛选已取消');
    try {
      const rows = await fetchHistoricalRows(stock.code, tradeDate, { fetchImpl, signal, lmt });
      const targetIndex = rows.findIndex((row) => row.date === tradeDate);
      if (targetIndex < 0) return { stock };
      matched += 1;
      if (targetIndex < 5) return { stock };
      const windowRows = rows.slice(targetIndex - 5, targetIndex + 1);
      let result = null;
      try {
        result = evaluateKlines(windowRows, tradeDate);
      } catch (error) {
        result = null;
      }
      if (!result) return { stock };
      const upToDate = rows.slice(0, targetIndex + 1);
      const segments = findConsecutiveRiseSegments(upToDate);
      if (segments.length === 0) return { stock };
      const maxRisePercent = Math.max(...segments.map((segment) => segment.gain)) * 100;
      return {
        stock,
        rows: upToDate,
        segments,
        target: windowRows[5],
        result: {
          ...result,
          maxRisePercent: Number(maxRisePercent.toFixed(2))
        }
      };
    } catch (error) {
      return { stock, error };
    } finally {
      completed += 1;
      onProgress?.({ total: stocks.length, candidates: universe.length, completed, matched });
    }
  }, requestDelayMs);

  const failures = outcomes.filter((outcome) => outcome.error);
  if (failures.length > 0) {
    const samples = failures.slice(0, 5).map(({ stock, error }) => `${stock.code}${error?.message ? `(${error.message})` : ''}`);
    console.error(`[历史行情缺失] ${failures.length}只无法判定，已跳过：${samples.join('、')}${failures.length > 5 ? ' 等' : ''}`);
  }

  if (universe.length > 100 && matched < universe.length * 0.1) {
    throw new Error(`无法获取 ${tradeDate} 的历史行情，请稍后重试或确认该日为交易日`);
  }

  const results = [];
  for (const outcome of outcomes) {
    if (!outcome.result) continue;
    const { stock, result, target, rows, segments } = outcome;
    rowsByCode.set(stock.code, rows);
    segmentsByCode.set(stock.code, segments);
    results.push({
      code: stock.code,
      name: stock.name,
      ...result,
      ...buildMetrics(stock, result, target)
    });
  }

  results.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

  const klines = {};
  if (generateKlines) {
    for (const stock of results) {
      const rows = rowsByCode.get(stock.code) || [];
      klines[stock.code] = {
        daily: rows.slice(-60),
        weekly: toWeeklyKlines(rows).slice(-60),
        segments: segmentsByCode.get(stock.code) || []
      };
    }
  }

  const images = {};
  if (generateImages) {
    for (const stock of results) {
      const rows = rowsByCode.get(stock.code) || [];
      images[stock.code] = createChartImages({
        code: stock.code,
        daily: rows.slice(-60),
        weekly: toWeeklyKlines(rows).slice(-60),
        segments: segmentsByCode.get(stock.code) || []
      });
    }
  }

  return {
    tradeDate,
    total: stocks.length,
    candidates: universe.length,
    failed: failures.length,
    results,
    klines,
    images
  };
}

module.exports = {
  fetchHistoricalRows,
  fetchTradingDates,
  getPreviousTradingDay,
  screenHistoricalDate
};
