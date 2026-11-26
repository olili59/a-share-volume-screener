'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  computeMovingAverages,
  fetchDailyKlines,
  fetchIndustries,
  findConsecutiveRiseSegments,
  getLatestMarketDate,
  isMainBoardStock,
  screenMarket,
  shanghaiDate,
  shanghaiTime,
  toWeeklyKlines
} = require('./screener');
const { sendReport } = require('./feishu');

const PUBLIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']]
]);

function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(body));
}

async function withMovingAverages(results, fetchImpl) {
  return Promise.all(results.map(async (stock) => {
    try {
      const klines = await fetchDailyKlines(stock.code, { fetchImpl, limit: 60 });
      return { ...stock, ...computeMovingAverages(klines) };
    } catch (error) {
      return { ...stock, ma5: null, ma10: null, ma30: null, ma60: null };
    }
  }));
}

async function withIndustries(results, fetchImpl) {
  if (results.length === 0) return results;
  let industries = new Map();
  try {
    industries = await fetchIndustries(results.map((stock) => stock.code), { fetchImpl });
  } catch (error) {
    industries = new Map();
  }
  return results.map((stock) => ({ ...stock, industry: industries.get(stock.code) || null }));
}

function createApplication(options = {}) {
  const env = options.env || process.env;
  const now = options.now || (() => new Date());
  const fetchImpl = options.fetchImpl || fetch;
  const sentKeys = new Set();
  let running = null;
  let lastAttemptDate = null;
  let nextRetryAt = 0;

  const state = {
    status: 'idle',
    tradeDate: null,
    updatedAt: null,
    results: [],
    total: 0,
    candidates: 0,
    completed: 0,
    error: null,
    push: {
      configured: Boolean(env.FEISHU_WEBHOOK_URL),
      status: 'not_run',
      updatedAt: null,
      batches: 0
    }
  };

  function snapshot() {
    return {
      ...state,
      push: { ...state.push },
      serverTime: now().toISOString(),
      running: Boolean(running)
    };
  }

  async function runPipeline({ push = false } = {}) {
    if (running) return running;

    const task = (async () => {
      let phase = 'calendar';
      state.status = 'running';
      state.error = null;
      state.results = [];
      state.total = 0;
      state.candidates = 0;
      state.completed = 0;
      state.push = {
        configured: Boolean(env.FEISHU_WEBHOOK_URL),
        status: 'not_run',
        updatedAt: null,
        batches: 0
      };

      try {
        const today = shanghaiDate(now());
        const latestMarketDate = await getLatestMarketDate({ fetchImpl });
        const closedToday = latestMarketDate === today && shanghaiTime(now()).minutes >= 15 * 60 + 5;
        if (!closedToday) {
          state.status = 'closed';
          state.tradeDate = latestMarketDate === today ? today : latestMarketDate;
          state.updatedAt = now().toISOString();
          state.push.status = 'not_required';
          state.error = latestMarketDate === today
            ? '当日行情尚未收盘，收盘后自动筛选，避免使用盘中不完整成交量'
            : `最近完成交易日为 ${latestMarketDate}，今日暂无收盘行情`;
          return { ok: true, skipped: true, tradeDate: state.tradeDate };
        }

        phase = 'screen';
        const report = await screenMarket({
          tradeDate: today,
          fetchImpl,
          onProgress: (progress) => {
            state.total = progress.total;
            state.candidates = progress.candidates;
            state.completed = progress.completed;
          }
        });
        const averaged = await withMovingAverages(report.results, fetchImpl);
        const results = await withIndustries(averaged, fetchImpl);
        state.status = 'success';
        state.tradeDate = report.tradeDate;
        state.results = results;
        state.total = report.total;
        state.candidates = report.candidates;
        state.completed = report.candidates;
        state.updatedAt = now().toISOString();

        if (!push) {
          state.push.status = state.push.configured ? 'pending' : 'not_configured';
          return { ok: true, ...report };
        }
        if (shanghaiTime(now()).minutes >= 18 * 60) {
          throw new Error('18:00前未完成筛选，本次不推送');
        }
        if (!env.FEISHU_WEBHOOK_URL) {
          state.push.status = 'not_configured';
          state.push.updatedAt = now().toISOString();
          return { ok: true, ...report, push: 'not_configured' };
        }

        phase = 'push';
        state.push.status = 'sending';
        const delivery = await sendReport({
          tradeDate: report.tradeDate,
          results: report.results,
          webhookUrl: env.FEISHU_WEBHOOK_URL,
          secret: env.FEISHU_SIGN,
          fetchImpl,
          now,
          sentKeys
        });
        state.push.status = 'sent';
        state.push.updatedAt = now().toISOString();
        state.push.batches = delivery.sent + delivery.skipped;
        return { ok: true, ...report, push: 'sent' };
      } catch (error) {
        state.status = 'error';
        state.error = error.message || '执行失败';
        state.updatedAt = now().toISOString();
        if (phase === 'push') {
          state.push.status = 'failed';
        } else {
          state.results = [];
          state.push.status = 'not_run';
        }
        return { ok: false, error: state.error };
      }
    })();

    running = task;
    try {
      return await task;
    } finally {
      running = null;
    }
  }

  async function scheduledTick() {
    const currentTime = now();
    const date = shanghaiDate(currentTime);
    const { minutes } = shanghaiTime(currentTime);
    if (minutes < 17 * 60 + 45 || minutes >= 17 * 60 + 56) return;
    if (running) return;
    if (date === lastAttemptDate && state.status !== 'error') return;
    if (state.status === 'error' && currentTime.getTime() < nextRetryAt) return;

    lastAttemptDate = date;
    const result = await runPipeline({ push: true });
    if (!result.ok) nextRetryAt = currentTime.getTime() + 5 * 60 * 1000;
  }

  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      if (request.method === 'GET' && url.pathname === '/healthz') {
        return json(response, 200, { ok: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/status') {
        return json(response, 200, snapshot());
      }
      if (request.method === 'POST' && url.pathname === '/api/refresh') {
        if (!running) void runPipeline({ push: false });
        return json(response, 202, { accepted: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/kline') {
        const code = String(url.searchParams.get('code') || '');
        if (!/^\d{6}$/.test(code) || !isMainBoardStock({ code })) {
          return json(response, 400, { error: '股票代码不合法' });
        }
        const daily = await fetchDailyKlines(code, { fetchImpl, limit: 320 });
        const klines = daily.slice(-60);
        return json(response, 200, {
          code,
          klines,
          segments: findConsecutiveRiseSegments(klines),
          weekly: toWeeklyKlines(daily).slice(-60)
        });
      }
      if (request.method === 'GET' && PUBLIC_FILES.has(url.pathname)) {
        const [fileName, contentType] = PUBLIC_FILES.get(url.pathname);
        const content = await fs.readFile(path.join(__dirname, 'public', fileName));
        response.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-cache'
        });
        return response.end(content);
      }
      return json(response, 404, { error: '页面不存在' });
    } catch (error) {
      return json(response, 500, { error: '服务暂时不可用' });
    }
  });

  const timer = setInterval(() => {
    void scheduledTick();
  }, 30000);
  timer.unref();

  return { server, runPipeline, scheduledTick, snapshot, timer };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('PORT必须是有效端口号');
    process.exit(1);
  }
  const { server } = createApplication();
  server.listen(port, '0.0.0.0', () => {
    console.log(`A股选股服务已启动，监听0.0.0.0:${port}`);
  });
  server.on('error', (error) => {
    console.error(`服务启动失败：${error.message}`);
    process.exit(1);
  });
}

module.exports = { createApplication };
