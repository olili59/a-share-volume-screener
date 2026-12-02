'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  fetchDailyKlines,
  fetchIndustries,
  findConsecutiveRiseSegments,
  getLatestMarketDate,
  isMainBoardStock,
  mapWithConcurrency,
  screenMarket,
  shanghaiDate,
  shanghaiTime,
  toWeeklyKlines
} = require('./screener');
const { sendReport } = require('./feishu');
const { createStore } = require('./store');
const { createFeishuStore } = require('./feishuStore');
const { createGithubStore } = require('./githubStore');
const { createChartImages } = require('./chartImage');
const { getPreviousTradingDay, screenHistoricalDate } = require('./backfill');
const { buildOverlapSummary } = require('./overlap');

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

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) {
        reject(new Error('请求体过大'));
        request.destroy();
      }
    });
    request.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(new Error('请求体格式不合法'));
      }
    });
    request.on('error', reject);
  });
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

function isWeekendInShanghai(date) {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short'
  }).format(date);
  return weekday === 'Sat' || weekday === 'Sun';
}

async function collectKlines(results, fetchImpl) {
  const klines = {};
  await mapWithConcurrency(results, 3, async (stock) => {
    try {
      const daily = await fetchDailyKlines(stock.code, { fetchImpl, limit: 320 });
      const recent = daily.slice(-60);
      klines[stock.code] = {
        daily: recent,
        weekly: toWeeklyKlines(daily).slice(-60),
        segments: findConsecutiveRiseSegments(recent)
      };
    } catch (error) {
      klines[stock.code] = null;
    }
  }, 120);
  return klines;
}

function createDualStore(primary, secondary) {
  async function save(record) {
    const slim = { ...record };
    if (slim.images) delete slim.images;
    await secondary.save(slim);
    await primary.save(record);
  }

  async function read(date) {
    try {
      return await primary.read(date);
    } catch (error) {
      return secondary.read(date);
    }
  }

  async function list() {
    const [primaryDates, secondaryDates] = await Promise.all([
      primary.list().catch(() => []),
      secondary.list().catch(() => [])
    ]);
    return [...new Set([...primaryDates, ...secondaryDates])].sort().reverse();
  }

  const downloadImage = typeof primary.downloadImage === 'function'
    ? primary.downloadImage.bind(primary)
    : (typeof secondary.downloadImage === 'function' ? secondary.downloadImage.bind(secondary) : undefined);

  return {
    save,
    read,
    list,
    downloadImage,
    supportsImages: Boolean(primary.supportsImages || secondary.supportsImages)
  };
}

function createArchiveStore(env, dataDir) {
  const localStore = createStore(dataDir);
  const githubToken = env.GITHUB_PAT || env.GITHUB_TOKEN;
  if (githubToken) {
    const githubStore = createGithubStore({
      token: githubToken,
      repo: env.GITHUB_REPO,
      branch: env.GITHUB_BRANCH,
      dir: env.GITHUB_ARCHIVE_DIR
    });
    return createDualStore(githubStore, localStore);
  }
  const appSecret = env.FEISHU_APP_CRED || env.FEISHU_APP_SECRET;
  const appToken = env.FEISHU_BASE_ID || env.FEISHU_BITABLE_APP_TOKEN;
  if (env.FEISHU_APP_ID && appSecret && appToken && env.FEISHU_BITABLE_TABLE_ID) {
    const cloudStore = createFeishuStore({
      appId: env.FEISHU_APP_ID,
      appSecret,
      appToken,
      tableId: env.FEISHU_BITABLE_TABLE_ID
    });
    return createDualStore(cloudStore, localStore);
  }
  return localStore;
}

function createApplication(options = {}) {
  const env = options.env || process.env;
  const now = options.now || (() => new Date());
  const fetchImpl = options.fetchImpl || fetch;
  const sentKeys = new Set();
  const store = options.store || createArchiveStore(env, options.dataDir || path.join(__dirname, 'data'));
  const imageCache = new Map();
  let running = null;
  let lastAttemptDate = null;
  let nextRetryAt = 0;
  let backfillJob = null;
  const PUSH_WINDOW_START = 14 * 60 + 15;
  const PUSH_WINDOW_END = 14 * 60 + 30;
  const CATCH_UP_DEADLINE = 23 * 60;
  const MAX_CATCH_UP_TRIES = 3;
  let catchUpDate = null;
  let catchUpTries = 0;
  let catchUpArchiveChecked = false;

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
    },
    archive: {
      status: 'idle',
      error: null,
      updatedAt: null
    }
  };

  function snapshot() {
    return {
      ...state,
      push: { ...state.push },
      archive: { ...state.archive },
      serverTime: now().toISOString(),
      running: Boolean(running)
    };
  }

  async function archiveSnapshot(report, results) {
    try {
      const klines = await collectKlines(report.results, fetchImpl);
      const record = {
        tradeDate: report.tradeDate,
        savedAt: now().toISOString(),
        total: report.total,
        candidates: report.candidates,
        results,
        klines
      };
      if (store.supportsImages) {
        record.images = {};
        for (const stock of results) {
          const kline = klines[stock.code];
          if (!kline) continue;
          record.images[stock.code] = createChartImages({
            code: stock.code,
            daily: kline.daily,
            weekly: kline.weekly,
            segments: kline.segments
          });
        }
      }
      await store.save(record);
      state.archive = { status: 'saved', error: null, updatedAt: now().toISOString() };
      console.log(`[存档] ${report.tradeDate} 已保存${results.length}只结果及K线`);
    } catch (error) {
      state.archive = { status: 'failed', error: error.message, updatedAt: now().toISOString() };
      console.error(`[存档失败] ${error.message}`);
    }
  }

  async function runBackfill(date) {
    const job = {
      date,
      status: 'running',
      total: 0,
      candidates: 0,
      completed: 0,
      matched: 0,
      results: 0,
      error: null,
      startedAt: now().toISOString(),
      updatedAt: now().toISOString()
    };
    backfillJob = job;
    try {
      const report = await screenHistoricalDate(date, {
        fetchImpl,
        generateImages: Boolean(store.supportsImages),
        generateKlines: true,
        onProgress: (progress) => {
          job.total = progress.total;
          job.candidates = progress.candidates;
          job.completed = progress.completed;
          job.matched = progress.matched;
          job.updatedAt = now().toISOString();
        }
      });
      job.total = report.total;
      job.candidates = report.candidates;
      job.completed = report.candidates;
      job.results = report.results;
      job.klines = report.klines;
      job.resultCount = report.results.length;
      job.savedAt = now().toISOString();
      job.updatedAt = job.savedAt;
      job.status = 'success';
      console.log(`[历史补筛] ${date} 完成，入选${report.results.length}只`);

      const record = {
        tradeDate: date,
        savedAt: job.savedAt,
        total: report.total,
        candidates: report.candidates,
        results: report.results
      };
      if (store.supportsImages) record.images = report.images;
      try {
        await store.save(record);
        job.archived = true;
      } catch (error) {
        job.archived = false;
        job.archiveError = error.message;
        console.error(`[历史补筛] ${date} 存档失败：${error.message}`);
      }
    } catch (error) {
      job.status = 'error';
      job.error = error.message || '历史筛选失败';
      job.updatedAt = now().toISOString();
      console.error(`[历史补筛失败] ${date} ${job.error}`);
    }
  }

  async function runPipeline({ push = false, manual = false, catchUp = false } = {}) {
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
      state.archive = { status: 'idle', error: null, updatedAt: null };

      try {
        const today = shanghaiDate(now());
        const latestMarketDate = await getLatestMarketDate({ fetchImpl });
        const { minutes } = shanghaiTime(now());
        // 以14:00为截止时间：14:15推送时用的就是截至14:00的盘中快照，不再跳过
        const intraday = latestMarketDate === today && minutes < PUSH_WINDOW_START && !catchUp && !manual;
        if (intraday) {
          state.status = 'closed';
          state.tradeDate = today;
          state.updatedAt = now().toISOString();
          state.push.status = 'not_required';
          state.error = '当日行情尚未到推送时间，14:15自动筛选推送';
          return { ok: true, skipped: true, tradeDate: state.tradeDate };
        }
        if (!manual && !catchUp && latestMarketDate !== today && minutes < PUSH_WINDOW_START) {
          state.status = 'closed';
          state.tradeDate = latestMarketDate;
          state.updatedAt = now().toISOString();
          state.push.status = 'not_required';
          state.error = `最近完成交易日为 ${latestMarketDate}，今日暂无收盘行情`;
          return { ok: true, skipped: true, tradeDate: state.tradeDate };
        }
        // 交易日（today === latestMarketDate）用 today；休市日（today !== latestMarketDate）用 latestMarketDate
        // 14:15推送窗口内：如果today是工作日（周一到周五），用today筛盘中快照
        // （即使新浪latestMarketDate还没更新到today，盘中日K行已有today数据）
        // 如果today是周末，用latestMarketDate（最近交易日）
        const inPushWindow = minutes >= PUSH_WINDOW_START && minutes < CATCH_UP_DEADLINE;
        const todayIsWeekday = !isWeekendInShanghai(now());
        const forceToday = manual ? (todayIsWeekday && inPushWindow) : (todayIsWeekday && (inPushWindow || latestMarketDate === today));
        const tradeDate = forceToday ? today : latestMarketDate;
        phase = 'screen';
        const report = await screenMarket({
          tradeDate,
          fetchImpl,
          onProgress: (progress) => {
            state.total = progress.total;
            state.candidates = progress.candidates;
            state.completed = progress.completed;
          }
        });
        const results = await withIndustries(report.results, fetchImpl);
        state.status = 'success';
        state.tradeDate = report.tradeDate;
        state.results = results;
        state.total = report.total;
        state.candidates = report.candidates;
        state.completed = report.candidates;
        state.updatedAt = now().toISOString();

        if (!push) {
          state.push.status = state.push.configured ? 'pending' : 'not_configured';
          await archiveSnapshot(report, results);
          return { ok: true, ...report };
        }
        if (!manual && !catchUp && minutes >= 14 * 60 + 45) {
          throw new Error('14:45前未完成筛选，本次不推送');
        }
        if (!env.FEISHU_WEBHOOK_URL) {
          state.push.status = 'not_configured';
          state.push.updatedAt = now().toISOString();
          await archiveSnapshot(report, results);
          return { ok: true, ...report, push: 'not_configured' };
        }

        phase = 'push';
        state.push.status = 'sending';
        const overlapSummary = await buildOverlapSummary({
          tradeDate: report.tradeDate,
          results: report.results,
          store,
          fetchImpl
        }).catch((error) => {
          console.error(`[交集汇总] 计算失败：${error.message}`);
          return '';
        });
        const delivery = await sendReport({
          tradeDate: report.tradeDate,
          results: report.results,
          webhookUrl: env.FEISHU_WEBHOOK_URL,
          secret: env.FEISHU_SIGN,
          fetchImpl,
          now,
          sentKeys,
          overlapSummary
        });
        state.push.status = 'sent';
        state.push.updatedAt = now().toISOString();
        state.push.batches = delivery.sent + delivery.skipped;
        console.log(`[推送] ${report.tradeDate} 入选${report.results.length}只，发送${delivery.sent}批，跳过重复${delivery.skipped}批`);
        if (report.failed > 0) console.error(`[推送] ${report.failed}只候选行情缺失，未纳入本次结果`);
        await archiveSnapshot(report, results);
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
        console.error(`[流程失败] ${phase} ${state.error}`);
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
    if (isWeekendInShanghai(currentTime)) return;
    if (minutes < PUSH_WINDOW_START || minutes >= CATCH_UP_DEADLINE) return;
    if (running) return;
    if (date === lastAttemptDate && state.status !== 'error') return;
    if (state.status === 'error' && currentTime.getTime() < nextRetryAt) return;

    const afterWindow = minutes >= PUSH_WINDOW_END;
    if (afterWindow) {
      if (catchUpDate !== date) {
        catchUpDate = date;
        catchUpTries = 0;
        catchUpArchiveChecked = false;
      }
      if (catchUpTries >= MAX_CATCH_UP_TRIES) return;
      if (!catchUpArchiveChecked) {
        catchUpArchiveChecked = true;
        try {
          await store.read(date);
          lastAttemptDate = date;
          console.log(`[定时任务] ${date} 已有存档，跳过补跑`);
          return;
        } catch (error) {
          // 无存档说明当日未推送，继续补跑
        }
      }
      catchUpTries += 1;
      console.log(`[定时任务] ${date} 已过推送窗口，唤醒后补跑（第${catchUpTries}次）`);
    } else {
      console.log(`[定时任务] ${date} 开始筛选并推送`);
    }

    lastAttemptDate = date;
    const result = await runPipeline({ push: true, catchUp: afterWindow });
    if (!result.ok) {
      nextRetryAt = currentTime.getTime() + 5 * 60 * 1000;
      console.error(`[定时任务] 失败，5分钟后重试`);
    }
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
        if (!running) void runPipeline({ push: false, manual: true });
        return json(response, 202, { accepted: true });
      }
      if (request.method === 'POST' && url.pathname === '/api/push') {
        if (running) return json(response, 409, { error: '任务正在运行，请稍后重试' });
        void runPipeline({ push: true, manual: true });
        return json(response, 202, { accepted: true });
      }
      if (request.method === 'POST' && url.pathname === '/api/cron/push') {
        if (!env.TRIGGER_KEY) {
          return json(response, 503, { error: '未配置 TRIGGER_KEY，外部触发器不可用' });
        }
        const providedKey = url.searchParams.get('key') || request.headers['x-trigger-key'] || '';
        const expectedKey = env.TRIGGER_KEY;
        // 使用常量时间比较防 timing side-channel
        const providedBuf = Buffer.from(String(providedKey), 'utf8');
        const expectedBuf = Buffer.from(String(expectedKey), 'utf8');
        const keyMatch = providedBuf.length === expectedBuf.length
          && crypto.timingSafeEqual(providedBuf, expectedBuf);
        if (!keyMatch) {
          return json(response, 403, { error: '触发密钥不正确' });
        }
        if (running) return json(response, 409, { error: '任务正在运行，请稍后重试' });
        const today = shanghaiDate(now());
        try {
          await store.read(today);
          return json(response, 200, { ok: true, skipped: '今日已存档', tradeDate: today });
        } catch (error) {
          if (error.code !== 'ENOENT') {
            return json(response, 500, { error: `读取存档失败：${error.message}` });
          }
        }
        void runPipeline({ push: true, manual: true, catchUp: true });
        return json(response, 202, { accepted: true });
      }
      if (request.method === 'GET' && url.pathname === '/api/history') {
        const date = url.searchParams.get('date');
        try {
          if (date) return json(response, 200, await store.read(date));
          return json(response, 200, { dates: await store.list() });
        } catch (error) {
          if (error.code === 'ENOENT') return json(response, 404, { error: '该交易日暂无存档' });
          return json(response, 400, { error: error.message });
        }
      }
      if (request.method === 'GET' && url.pathname === '/api/trading-days/previous') {
        const before = String(url.searchParams.get('before') || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(before)) {
          return json(response, 400, { error: '基准日期不合法' });
        }
        try {
          const date = await getPreviousTradingDay(before, { fetchImpl });
          return json(response, 200, { date });
        } catch (error) {
          return json(response, 502, { error: error.message || '获取上一交易日失败' });
        }
      }
      if (request.method === 'GET' && url.pathname === '/api/backfill/status') {
        return json(response, 200, backfillJob || { status: 'idle' });
      }
      if (request.method === 'POST' && url.pathname === '/api/history/backfill') {
        let body;
        try {
          body = await readJsonBody(request);
        } catch (error) {
          return json(response, 400, { error: error.message });
        }
        const date = String(body?.date || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return json(response, 400, { error: '交易日期不合法' });
        }
        try {
          await store.read(date);
          return json(response, 200, { archived: true, tradeDate: date });
        } catch (error) {
          if (error.code !== 'ENOENT') {
            console.error(`[存档读取失败] ${date} ${error.message}，改为现场补筛`);
          }
        }
        if (backfillJob && backfillJob.status === 'running') {
          return json(response, 409, { error: `正在补筛 ${backfillJob.date}，请等待完成`, date: backfillJob.date });
        }
        void runBackfill(date);
        return json(response, 202, { accepted: true, date });
      }
      if (request.method === 'GET' && url.pathname === '/api/history/image') {
        const date = String(url.searchParams.get('date') || '');
        const code = String(url.searchParams.get('code') || '');
        const type = url.searchParams.get('type') === 'weekly' ? 'weekly' : 'daily';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{6}$/.test(code)) {
          return json(response, 400, { error: '参数不合法' });
        }
        if (typeof store.downloadImage !== 'function') {
          return json(response, 404, { error: '当前存储不支持图片' });
        }
        try {
          const snapshot = await store.read(date);
          const token = snapshot.images?.[code]?.[type]?.[0]?.token;
          if (!token) return json(response, 404, { error: '该日期无K线图片' });
          let buffer = imageCache.get(token);
          if (!buffer) {
            const media = await store.downloadImage(token);
            buffer = media.buffer;
            imageCache.set(token, buffer);
            if (imageCache.size > 200) imageCache.delete(imageCache.keys().next().value);
          }
          response.writeHead(200, {
            'Content-Type': 'image/png',
            'Cache-Control': 'public, max-age=86400'
          });
          return response.end(buffer);
        } catch (error) {
          if (error.code === 'ENOENT') return json(response, 404, { error: '该交易日暂无存档' });
          return json(response, 500, { error: error.message });
        }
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

module.exports = { createApplication, createDualStore };
