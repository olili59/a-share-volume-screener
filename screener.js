'use strict';

const LIST_URL = 'https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList';
const KLINE_HOSTS = [
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/fqkline/get',
  'https://ifzq.gtimg.cn/appstock/app/fqkline/get',
  'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get'
];
const MAIN_BOARD_PATTERN = /^(?:600|601|603|605|000|001|002|003)\d{3}$/;

function shanghaiDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function shanghaiTime(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    minutes: Number(values.hour) * 60 + Number(values.minute),
    seconds: Number(values.second)
  };
}

function isMainBoardStock(stock) {
  return MAIN_BOARD_PATTERN.test(stock.code);
}

function isStStock(name) {
  return /ST/i.test(String(name || ''));
}

function parseKlineRows(klines) {
  if (!Array.isArray(klines)) return [];
  return klines.map((line) => {
    const fields = Array.isArray(line) ? line : String(line).split(',');
    return {
      date: fields[0],
      open: Number(fields[1]),
      close: Number(fields[2]),
      high: Number(fields[3]),
      low: Number(fields[4]),
      volume: Number(fields[5])
    };
  }).filter((row) => row.date && Number.isFinite(row.close));
}

const SINA_KLINE_URL = 'https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_kl=/CN_MarketDataService.getKLineData';

async function fetchSinaKlineRows(symbol, limit, options = {}) {
  const { fetchImpl = fetch, signal } = options;
  if (signal?.aborted) throw new Error('筛选已超时');
  const query = new URLSearchParams({
    symbol,
    scale: '240',
    ma: 'no',
    datalen: String(limit)
  });
  const response = await fetchImpl(`${SINA_KLINE_URL}?${query}`, {
    signal: AbortSignal.timeout(8000),
    headers: {
      Accept: '*/*',
      Referer: 'https://finance.sina.com.cn/',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
    }
  });
  if (!response.ok) throw new Error(`新浪行情返回HTTP ${response.status}`);
  const text = await response.text();
  const match = text.match(/\((\[[\s\S]*\])\)/);
  if (!match) throw new Error('新浪日K格式异常');
  return JSON.parse(match[1]).map((row) => ({
    date: row.day,
    open: Number(row.open),
    close: Number(row.close),
    high: Number(row.high),
    low: Number(row.low),
    volume: Number(row.volume) / 100
  })).filter((row) => row.date && Number.isFinite(row.close) && Number.isFinite(row.volume));
}

async function fetchKlineRows(code, options = {}) {
  const { limit = 6, fetchImpl, signal } = options;
  const market = code.startsWith('6') ? 1 : 0;
  const symbol = `${market === 1 ? 'sh' : 'sz'}${code}`;
  let lastError;

  try {
    const rows = await fetchSinaKlineRows(symbol, limit, options);
    if (rows.length > 0) return rows;
    lastError = new Error('未获取到该股票日K数据');
  } catch (error) {
    if (signal?.aborted) throw error;
    lastError = error;
  }

  for (let hostIndex = 0; hostIndex < KLINE_HOSTS.length; hostIndex += 1) {
    try {
      const payload = await fetchJson(klineUrl(`${market}.${code}`, limit, hostIndex), {
        fetchImpl,
        signal,
        retries: 1
      });
      const rows = parseKlineRows(payload?.data?.[symbol]?.day);
      if (rows.length > 0) return rows;
      lastError = new Error('未获取到该股票日K数据');
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }

  throw lastError || new Error('未获取到该股票日K数据');
}

async function fetchDailyKlines(code, options = {}) {
  return fetchKlineRows(code, { limit: 60, ...options });
}

function isLimitUpClose(close, previousClose) {
  if (!Number.isFinite(close) || !Number.isFinite(previousClose) || previousClose <= 0) return false;
  const limitPrice = Math.round(previousClose * 1.1 * 100) / 100;
  return close >= limitPrice - 0.001;
}

function hasLimitUpStreak(rows) {
  for (let index = 2; index < rows.length; index += 1) {
    if (
      isLimitUpClose(rows[index].close, rows[index - 1].close)
      && isLimitUpClose(rows[index - 1].close, rows[index - 2].close)
    ) {
      return true;
    }
  }
  return false;
}

const INDUSTRY_URL = 'https://push2.eastmoney.com/api/qt/ulist.np/get';

async function fetchIndustries(codes, options = {}) {
  const { fetchImpl = fetch, signal } = options;
  const industries = new Map();
  const chunks = [];
  for (let index = 0; index < codes.length; index += 50) {
    chunks.push(codes.slice(index, index + 50));
  }

  for (const chunk of chunks) {
    const query = new URLSearchParams({
      secids: chunk.map((code) => `${code.startsWith('6') ? '1' : '0'}.${code}`).join(','),
      fields: 'f12,f100'
    });
    const payload = await fetchJson(`${INDUSTRY_URL}?${query}`, { fetchImpl, signal, retries: 1 });
    const diff = payload?.data?.diff;
    const items = Array.isArray(diff) ? diff : Object.values(diff || {});
    for (const item of items) {
      if (item?.f12 && item?.f100 && item.f100 !== '-') {
        industries.set(String(item.f12), String(item.f100));
      }
    }
  }

  return industries;
}

function weekKeyOf(dateText) {
  const date = new Date(`${dateText}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return dateText;
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}

function toWeeklyKlines(rows) {
  const weeks = [];
  let current = null;
  for (const row of rows) {
    const key = weekKeyOf(row.date);
    if (!current || current.key !== key) {
      current = {
        key,
        date: row.date,
        open: row.open,
        close: row.close,
        high: row.high,
        low: row.low,
        volume: row.volume
      };
      weeks.push(current);
    } else {
      current.date = row.date;
      current.close = row.close;
      current.high = Math.max(current.high, row.high);
      current.low = Math.min(current.low, row.low);
      current.volume += row.volume;
    }
  }
  return weeks.map(({ key, ...week }) => week);
}

function findConsecutiveRiseSegments(rows, options = {}) {
  const { recentSkip = 6, lookback = 50, threshold = 0.1 } = options;
  if (!Array.isArray(rows) || rows.length < recentSkip + 3) return [];
  const end = rows.length - 1 - recentSkip;
  const start = Math.max(1, rows.length - 1 - lookback);
  const segments = [];
  let runStart = -1;

  for (let index = start; index <= end + 1; index += 1) {
    const rising = index <= end && rows[index].close > rows[index - 1].close;
    if (rising) {
      if (runStart === -1) runStart = index;
      continue;
    }
    if (runStart !== -1) {
      const runEnd = index - 1;
      const base = rows[runStart - 1].close;
      if (
        runEnd - runStart + 1 >= 2
        && base > 0
        && rows[runEnd].close / base - 1 > threshold
      ) {
        segments.push({ start: runStart, end: runEnd, gain: rows[runEnd].close / base - 1 });
      }
      runStart = -1;
    }
  }
  return segments;
}

function hasConsecutiveRise(rows, options = {}) {
  return findConsecutiveRiseSegments(rows, options).length > 0;
}

function evaluateKlines(klines, tradeDate) {
  if (!Array.isArray(klines) || klines.length < 6) {
    throw new Error('最近6个交易日行情不完整');
  }

  const rows = klines.slice(-6).map((line) => {
    if (line && typeof line === 'object' && !Array.isArray(line)) {
      return { date: line.date, close: Number(line.close), volume: Number(line.volume) };
    }
    const fields = Array.isArray(line) ? line : String(line).split(',');
    return {
      date: fields[0],
      close: Number(fields[2]),
      volume: Number(fields[5])
    };
  });

  if (rows[5].date !== tradeDate) {
    throw new Error(`最新行情日期为${rows[5].date || '未知'}，不是${tradeDate}`);
  }
  if (rows.some((row) => !Number.isFinite(row.close) || !Number.isFinite(row.volume))) {
    throw new Error('行情包含无效价格或成交量');
  }

  const previousRows = rows.slice(0, 5);
  const previousFiveVolume = previousRows.reduce((sum, row) => sum + row.volume, 0);
  const previousFiveClose = previousRows.reduce((sum, row) => sum + row.close, 0);
  const current = rows[5];
  const previousClose = rows[4].close;
  const averageVolume = previousFiveVolume / 5;
  const averageClose = previousFiveClose / 5;
  if (
    current.close <= previousClose
    || current.close <= averageClose
    || hasLimitUpStreak(rows)
    || current.volume * 5 < previousFiveVolume * 2
  ) {
    return null;
  }

  return {
    tradeDate,
    close: current.close,
    changePercent: previousClose > 0 ? Number(((current.close / previousClose - 1) * 100).toFixed(4)) : 0,
    volume: current.volume,
    averageVolume,
    volumeRatio: averageVolume > 0 ? current.volume / averageVolume : 0,
    averageClose: Number(averageClose.toFixed(4))
  };
}

async function fetchJson(url, options = {}) {
  const {
    fetchImpl = fetch,
    timeoutMs = 8000,
    retries = 2,
    signal
  } = options;
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          Referer: 'https://gu.qq.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'
        }
      });
      if (!response.ok) {
        const failure = new Error(`行情接口返回HTTP ${response.status}`);
        failure.status = response.status;
        throw failure;
      }
      return await response.json();
    } catch (error) {
      lastError = error;
      if (signal?.aborted) break;
      if (attempt < retries) {
        const throttled = error.status === 429 || error.status >= 500;
        const base = throttled ? 1500 : 300;
        const delay = base * (2 ** attempt) + Math.floor(Math.random() * 200);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }

  const reason = lastError?.cause?.message || lastError?.message || '未知错误';
  const code = lastError?.cause?.code || lastError?.code;
  const target = new URL(url);
  console.error(`[行情请求失败] ${target.hostname}${target.pathname} ${code || reason}`);
  throw new Error(`行情请求失败：${reason}${code ? `（${code}）` : ''}`, { cause: lastError });
}

function symbolForSecid(secid) {
  const [market, code] = secid.split('.');
  return `${market === '1' ? 'sh' : 'sz'}${code}`;
}

function klineUrl(secid, limit = 6, hostIndex = 0) {
  const query = new URLSearchParams({
    param: `${symbolForSecid(secid)},day,,,${limit},`
  });
  return `${KLINE_HOSTS[hostIndex % KLINE_HOSTS.length]}?${query}`;
}

async function getLatestMarketDate(options = {}) {
  try {
    const rows = await fetchSinaKlineRows('sh000001', 1, options);
    if (rows.length > 0) return rows[rows.length - 1].date;
  } catch (error) {
    if (options.signal?.aborted) throw error;
  }
  const payload = await fetchJson(klineUrl('1.000001', 1), options);
  const line = payload?.data?.sh000001?.day?.[0];
  if (!line) throw new Error('无法取得市场交易日历');
  return Array.isArray(line) ? line[0] : String(line).split(',')[0];
}

async function getMainBoardStocks(options = {}) {
  const stocks = [];
  const pageSize = 200;
  let offset = 0;
  let received = 0;
  let total = Infinity;

  while (received < total) {
    const query = new URLSearchParams({
      board_code: 'aStock',
      sort_type: 'price',
      direct: 'down',
      offset: String(offset),
      count: String(pageSize)
    });
    const payload = await fetchJson(`${LIST_URL}?${query}`, options);
    const rankList = payload?.data?.rank_list;
    if (!Array.isArray(rankList)) throw new Error('股票列表格式异常');
    total = Number(payload.data.total) || rankList.length;
    received += rankList.length;
    offset += rankList.length;

    for (const item of rankList) {
      const symbol = String(item.code || '');
      const stock = {
        code: symbol.slice(2),
        name: String(item.name || ''),
        price: Number(item.zxj),
        changePercent: Number(item.zdf),
        turnoverRate: Number(item.hsl),
        listedVolumeRatio: Number(item.lb),
        amount: Number(item.turnover) * 10000,
        marketCap: Number(item.zsz) * 100000000,
        market: symbol.startsWith('sh') ? 1 : 0
      };
      if (isMainBoardStock(stock)) stocks.push(stock);
    }

    if (rankList.length === 0) break;
  }

  return stocks;
}

async function mapWithConcurrency(items, limit, worker, delayMs = 0) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      if (delayMs > 0 && index >= limit) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      results[index] = await worker(items[index], index);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

async function screenMarket(options = {}) {
  const {
    tradeDate,
    fetchImpl,
    onProgress,
    signal,
    concurrency = 3,
    requestDelayMs = 150
  } = options;
  if (!tradeDate) throw new Error('缺少交易日期');

  const stocks = await getMainBoardStocks({ fetchImpl, signal });
  const rising = stocks.filter((stock) => (
    Number.isFinite(stock.price)
    && Number.isFinite(stock.changePercent)
    && stock.changePercent > 0
    && !isStStock(stock.name)
  ));
  const candidates = rising.filter((stock) => (
    (!Number.isFinite(stock.listedVolumeRatio) || stock.listedVolumeRatio >= 1.8)
    && Number.isFinite(stock.turnoverRate) && stock.turnoverRate > 6
  ));
  onProgress?.({ total: stocks.length, candidates: candidates.length, completed: 0 });
  let completed = 0;

  const outcomes = await mapWithConcurrency(candidates, concurrency, async (stock) => {
    if (signal?.aborted) throw new Error('筛选已超时');
    try {
      const rows = await fetchKlineRows(stock.code, { fetchImpl, signal, limit: 60 });
      const result = evaluateKlines(rows, tradeDate);
      const segments = findConsecutiveRiseSegments(rows);
      if (!result || segments.length === 0) return { result: null, stock };
      const maxRisePercent = Math.max(...segments.map((segment) => segment.gain)) * 100;
      return { result: { ...result, maxRisePercent: Number(maxRisePercent.toFixed(2)) }, stock };
    } catch (error) {
      return { error, stock };
    } finally {
      completed += 1;
      onProgress?.({ total: stocks.length, candidates: candidates.length, completed });
    }
  }, requestDelayMs);

  const failures = outcomes.filter((outcome) => outcome.error);
  if (failures.length > 0) {
    const samples = failures.slice(0, 5).map(({ stock, error }) => `${stock.code}${error?.message ? `(${error.message})` : ''}`);
    console.error(`[行情缺失] ${failures.length}只候选无法判定，已跳过：${samples.join('、')}${failures.length > 5 ? ' 等' : ''}`);
  }

  const results = outcomes
    .filter((outcome) => outcome.result)
    .map(({ stock, result }) => {
      const averageMarketCap = stock.marketCap > 0 && result.close > 0
        ? stock.marketCap * (result.averageClose / result.close)
        : null;
      const amount = Number.isFinite(stock.amount) ? stock.amount : null;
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
        code: stock.code,
        name: stock.name,
        ...result,
        amount,
        turnoverRate: Number.isFinite(stock.turnoverRate) ? stock.turnoverRate : null,
        averageMarketCap,
        turnoverToCapRatio,
        score: score === null ? null : Number(score.toFixed(4))
      };
    })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

  return {
    tradeDate,
    total: stocks.length,
    candidates: candidates.length,
    failed: failures.length,
    results
  };
}

module.exports = {
  evaluateKlines,
  fetchIndustries,
  findConsecutiveRiseSegments,
  fetchDailyKlines,
  fetchJson,
  getLatestMarketDate,
  getMainBoardStocks,
  hasConsecutiveRise,
  isMainBoardStock,
  isStStock,
  parseKlineRows,
  klineUrl,
  mapWithConcurrency,
  screenMarket,
  shanghaiDate,
  shanghaiTime,
  toWeeklyKlines
};
