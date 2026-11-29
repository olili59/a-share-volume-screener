'use strict';

const elements = Object.fromEntries([
  'clock', 'refresh-button', 'result-count', 'trade-date', 'screen-status',
  'screen-detail', 'progress-wrap', 'progress-bar', 'push-status', 'push-detail',
  'error-banner', 'results-caption', 'updated-at', 'table-wrap', 'results-body',
  'empty-state', 'empty-title', 'empty-copy', 'chart-modal', 'chart-title',
  'chart-status', 'chart-canvas', 'chart-canvas-weekly', 'chart-close', 'copy-codes',
  'push-button', 'history-select', 'history-date'
].map((id) => [id, document.getElementById(id)]));

let currentState = null;
let pollTimer = null;
let copyTimer = null;
let historyMode = false;
let historySnapshot = null;
let backfillMode = false;
let latestTradeDate = null;
let dateTouched = false;

async function copyAllCodes() {
  const codes = (currentState?.results || []).map((stock) => stock.code);
  if (codes.length === 0) return;
  const text = codes.join(',');
  try {
    await navigator.clipboard.writeText(text);
  } catch (error) {
    const helper = document.createElement('textarea');
    helper.value = text;
    document.body.appendChild(helper);
    helper.select();
    document.execCommand('copy');
    helper.remove();
  }
  const button = elements['copy-codes'];
  button.textContent = `已复制 ${codes.length} 只`;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    button.textContent = '复制全部代码';
  }, 2000);
}

const screenLabels = {
  idle: ['等待筛选', '首次访问将自动开始'],
  running: ['正在筛选', '正在获取并核对日K数据'],
  success: ['筛选完成', '本次行情数据完整'],
  error: ['执行失败', '请稍后重试'],
  closed: ['今日休市', '不执行选股与飞书推送'],
  history: ['历史存档', '展示已保存的推送数据']
};

const pushLabels = {
  not_run: '尚未推送',
  pending: '等待定时推送',
  sending: '正在推送',
  sent: '已发送至飞书群',
  failed: '飞书推送失败',
  not_configured: '未配置，仅网页展示',
  not_required: '休市不推送'
};

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function formatDateTime(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).format(new Date(value));
}

function formatMultiple(value) {
  return Number.isFinite(value) ? `${value.toFixed(2)}×` : '—';
}

function formatRatio(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—';
}

function formatPercent(value) {
  return Number.isFinite(value) ? `${value.toFixed(2)}%` : '—';
}

function renderStockRow(stock) {
  return `
      <tr class="stock-row" data-code="${escapeHtml(stock.code)}" data-name="${escapeHtml(stock.name)}">
        <td><span class="stock-name">${escapeHtml(stock.name)}</span><span class="stock-code">${escapeHtml(stock.code)}</span></td>
        <td class="price-value">${stock.close.toFixed(2)}</td>
        <td class="rise">+${stock.changePercent.toFixed(2)}%</td>
        <td>${formatPercent(stock.turnoverRate)}</td>
        <td><span class="ratio-badge">${stock.volumeRatio.toFixed(2)}×</span></td>
        <td>${formatMultiple(stock.close / stock.averageClose)}</td>
        <td><span class="gain-badge">${formatPercent(stock.maxRisePercent)}</span></td>
        <td><span class="cap-badge">${formatRatio(stock.turnoverToCapRatio)}</span></td>
        <td><span class="score-badge">${Number.isFinite(stock.score) ? stock.score.toFixed(3) : '—'}</span></td>
      </tr>`;
}

function renderResultGroups(results) {
  const groups = new Map();
  for (const stock of results) {
    const sector = stock.industry || '其他';
    if (!groups.has(sector)) groups.set(sector, []);
    groups.get(sector).push(stock);
  }
  return [...groups.entries()].map(([sector, stocks]) => `
      <tr class="sector-row"><td colspan="9">${escapeHtml(sector)}<span>${stocks.length} 只</span></td></tr>
      ${stocks.map(renderStockRow).join('')}`).join('');
}

function render(state) {
  currentState = state;
  const isRunning = state.status === 'running' || state.running;
  const busy = isRunning || backfillMode;
  const screen = screenLabels[state.status] || ['状态未知', '请刷新重试'];
  elements['refresh-button'].disabled = busy;
  elements['refresh-button'].classList.toggle('loading', isRunning);
  elements['refresh-button'].querySelector('span').textContent = isRunning ? '正在筛选' : '立即筛选';
  elements['history-date'].disabled = busy;
  elements['push-button'].disabled = busy;
  elements['result-count'].textContent = state.tradeDate ? state.results.length : '—';
  elements['trade-date'].textContent = state.tradeDate ? `${state.tradeDate} 交易日` : '等待首次筛选';
  elements['screen-status'].textContent = screen[0];
  elements['screen-detail'].textContent = isRunning && state.candidates
    ? `已核对 ${state.completed} / ${state.candidates} 只收涨股票`
    : screen[1];
  elements['progress-wrap'].hidden = !isRunning || !state.candidates;
  elements['progress-bar'].style.width = state.candidates
    ? `${Math.min(100, state.completed / state.candidates * 100)}%`
    : '0%';
  elements['push-status'].textContent = pushLabels[state.push.status] || '状态未知';
  elements['push-detail'].textContent = state.push.configured
    ? (state.push.updatedAt ? `最近处理 ${formatDateTime(state.push.updatedAt)}` : '群机器人已配置')
    : '配置群机器人环境变量后自动启用';

  elements['error-banner'].hidden = !state.error;
  elements['error-banner'].textContent = state.error || '';
  if (!state.error && state.archive && state.archive.status === 'failed') {
    elements['error-banner'].hidden = false;
    elements['error-banner'].textContent = `结果已展示，但未保存到飞书表格：${state.archive.error}`;
  }
  elements['updated-at'].textContent = formatDateTime(state.updatedAt);
  elements['results-caption'].textContent = state.status === 'history'
    ? `历史存档 ${state.tradeDate}，共 ${state.results.length} 只，按综合分从高到低排列`
    : state.status === 'success'
      ? `扫描 ${state.total} 只主板股票，按综合分从高到低排列，并按板块归类`
      : '按综合分从高到低排列，并按板块归类';

  const hasResults = state.results.length > 0;
  elements['table-wrap'].hidden = !hasResults;
  elements['copy-codes'].hidden = !hasResults;
  elements['empty-state'].hidden = hasResults;
  if (hasResults) {
    elements['results-body'].innerHTML = renderResultGroups(state.results);
  } else if (state.status === 'success') {
    elements['empty-title'].textContent = '今日无入选股票';
    elements['empty-copy'].textContent = '没有股票同时满足放量、收涨、站上5日均价、非连板且前6至50日有连涨超10%的条件。';
  } else if (state.status === 'closed') {
    elements['empty-title'].textContent = '今日休市';
    elements['empty-copy'].textContent = `最近交易日为 ${state.tradeDate || '未知'}，下个交易日将自动更新。`;
  } else if (state.status === 'running') {
    elements['empty-title'].textContent = '正在扫描沪深主板';
    elements['empty-copy'].textContent = '行情核对需要一些时间，请保持页面打开。';
  } else if (state.status === 'error') {
    elements['empty-title'].textContent = '本次筛选未完成';
    elements['empty-copy'].textContent = '为避免误导，不展示不完整的结果。';
  }

  clearTimeout(pollTimer);
  if (historyMode) return;
  pollTimer = setTimeout(loadStatus, isRunning ? 2000 : 30000);
}

async function loadHistoryDates() {
  try {
    const response = await fetch('/api/history', { cache: 'no-store' });
    if (!response.ok) return;
    const payload = await response.json();
    const select = elements['history-select'];
    const current = select.value;
    select.innerHTML = '<option value="">实时</option>'
      + (payload.dates || []).map((date) => `<option value="${date}">${date}</option>`).join('');
    select.value = current;
  } catch (error) {
    // 历史列表加载失败不影响实时视图
  }
}

function setHistorySelect(date) {
  const select = elements['history-select'];
  if (![...select.options].some((option) => option.value === date)) {
    const option = document.createElement('option');
    option.value = date;
    option.textContent = date;
    select.appendChild(option);
  }
  select.value = date;
}

function renderHistoryPayload(payload) {
  historySnapshot = payload;
  historyMode = true;
  clearTimeout(pollTimer);
  render({
    status: 'history',
    tradeDate: payload.tradeDate,
    updatedAt: payload.savedAt || null,
    results: payload.results || [],
    total: payload.total || 0,
    candidates: payload.candidates || 0,
    completed: payload.candidates || 0,
    error: null,
    push: {
      configured: true,
      status: 'sent',
      updatedAt: payload.savedAt || null,
      batches: 0
    }
  });
  setHistorySelect(payload.tradeDate);
}

async function loadHistory(date) {
  if (!date) {
    historyMode = false;
    historySnapshot = null;
    await loadStatus();
    return;
  }
  try {
    const response = await fetch(`/api/history?date=${encodeURIComponent(date)}`, { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '存档读取失败');
    renderHistoryPayload(payload);
  } catch (error) {
    elements['error-banner'].hidden = false;
    elements['error-banner'].textContent = error.message;
  }
}

async function loadStatus() {
  if (historyMode || backfillMode) return;
  try {
    const response = await fetch('/api/status', { cache: 'no-store' });
    if (!response.ok) throw new Error('状态获取失败');
    const state = await response.json();
    if (state.tradeDate) latestTradeDate = state.tradeDate;
    syncDefaultDate();
    render(state);
    if (state.status === 'idle' && !state.running) await requestRefresh();
  } catch (error) {
    elements['screen-status'].textContent = '连接失败';
    elements['screen-detail'].textContent = '无法连接选股服务，请稍后重试';
    clearTimeout(pollTimer);
    pollTimer = setTimeout(loadStatus, 10000);
  }
}

function syncDefaultDate() {
  if (dateTouched || !latestTradeDate) return;
  elements['history-date'].value = latestTradeDate;
}

async function requestRefresh() {
  if (currentState?.running) return;
  historyMode = false;
  historySnapshot = null;
  elements['history-select'].value = '';
  elements['refresh-button'].disabled = true;
  try {
    const response = await fetch('/api/refresh', { method: 'POST' });
    if (!response.ok) throw new Error('启动筛选失败');
    await loadStatus();
  } catch (error) {
    elements['error-banner'].hidden = false;
    elements['error-banner'].textContent = error.message;
    elements['refresh-button'].disabled = false;
  }
}

async function requestPush() {
  if (currentState?.running) return;
  if (!window.confirm('将立即重新筛选并推送最新交易日结果到飞书群，确认发送？')) return;
  historyMode = false;
  historySnapshot = null;
  elements['history-select'].value = '';
  const button = elements['push-button'];
  button.disabled = true;
  try {
    const response = await fetch('/api/push', { method: 'POST' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || '启动推送失败');
    await loadStatus();
  } catch (error) {
    elements['error-banner'].hidden = false;
    elements['error-banner'].textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

function showError(error) {
  elements['error-banner'].hidden = false;
  elements['error-banner'].textContent = error?.message || String(error || '操作失败');
}

function shanghaiToday() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date());
}

function showBackfillProgress(date, job) {
  const total = job?.candidates || 0;
  const completed = job?.completed || 0;
  elements['result-count'].textContent = '—';
  elements['trade-date'].textContent = `${date} 交易日`;
  elements['screen-status'].textContent = '正在现场筛选';
  elements['screen-detail'].textContent = total
    ? `已核对 ${completed} / ${total} 只股票`
    : '正在获取股票列表，请稍候';
  elements['progress-wrap'].hidden = !total;
  elements['progress-bar'].style.width = total ? `${Math.min(100, (completed / total) * 100)}%` : '0%';
  elements['push-status'].textContent = '现场筛选不推送';
  elements['push-detail'].textContent = '历史数据仅用于网页查看';
  elements['results-caption'].textContent = `现场筛选 ${date}，完成后自动展示`;
  elements['table-wrap'].hidden = true;
  elements['copy-codes'].hidden = true;
  elements['empty-state'].hidden = false;
  elements['empty-title'].textContent = '正在按指定交易日筛选';
  elements['empty-copy'].textContent = `正在为 ${date} 重新筛选，需要一些时间，请保持页面打开。`;
}

async function pollBackfill(date) {
  const deadline = Date.now() + 15 * 60 * 1000;
  let consecutiveErrors = 0;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    let job;
    try {
      const response = await fetch('/api/backfill/status', { cache: 'no-store' });
      if (!response.ok) throw new Error('筛选状态获取失败');
      job = await response.json();
      consecutiveErrors = 0;
    } catch (error) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 5) throw error;
      continue;
    }
    if (job.status === 'running') {
      if (job.date === date) showBackfillProgress(date, job);
      continue;
    }
    if (job.status === 'success' && job.date === date) return job;
    if (job.status === 'error' && job.date === date) throw new Error(job.error || '现场筛选失败');
    throw new Error('筛选任务已结束，请重试');
  }
  throw new Error('现场筛选超时，请稍后重试');
}

function renderLiveBackfill(job) {
  const snapshot = {
    tradeDate: job.date,
    savedAt: job.savedAt || null,
    total: job.total || 0,
    candidates: job.candidates || 0,
    results: job.results || [],
    klines: job.klines || {}
  };
  historySnapshot = snapshot;
  historyMode = true;
  clearTimeout(pollTimer);
  render({
    status: 'history',
    tradeDate: snapshot.tradeDate,
    updatedAt: snapshot.savedAt,
    results: snapshot.results,
    total: snapshot.total,
    candidates: snapshot.candidates,
    completed: snapshot.candidates,
    error: null,
    push: {
      configured: true,
      status: 'not_run',
      updatedAt: null,
      batches: 0
    }
  });
  elements['results-caption'].textContent = `现场筛选 ${snapshot.tradeDate}，共 ${snapshot.results.length} 只，按综合分从高到低排列`;
  setHistorySelect(snapshot.tradeDate);
  if (job.archived) {
    elements['push-status'].textContent = '已保存到飞书表格';
    elements['push-detail'].textContent = '可在多维表格中查看该日记录';
  } else {
    elements['push-status'].textContent = '未保存到飞书';
    elements['push-detail'].textContent = '飞书应用权限受限';
    const reason = job.archiveError || '未知原因';
    elements['error-banner'].hidden = false;
    elements['error-banner'].textContent = `结果已在网页展示，但写入飞书表格失败：${reason}。请检查飞书自建应用的多维表格权限。`;
  }
}

async function openHistoricalDate(date) {
  backfillMode = true;
  elements['history-date'].disabled = true;
  elements['refresh-button'].disabled = true;
  elements['push-button'].disabled = true;
  showBackfillProgress(date, null);
  try {
    const response = await fetch('/api/history/backfill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || '启动现场筛选失败');
    elements['error-banner'].hidden = true;
    if (payload.archived) {
      backfillMode = false;
      await loadHistory(date);
    } else {
      const job = await pollBackfill(date);
      backfillMode = false;
      renderLiveBackfill(job);
    }
    void loadHistoryDates();
  } catch (error) {
    backfillMode = false;
    if (historySnapshot && historySnapshot.results) {
      renderHistoryPayload(historySnapshot);
    } else {
      await loadStatus();
    }
    showError(error);
  }
}

async function requestScreen() {
  if (backfillMode || currentState?.running) return;
  const date = String(elements['history-date'].value || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    showError(new Error('请选择筛选日期'));
    return;
  }
  if (date > shanghaiToday()) {
    showError(new Error('不能筛选未来交易日'));
    return;
  }
  elements['error-banner'].hidden = true;
  if (!latestTradeDate || date >= latestTradeDate) {
    await requestRefresh();
    return;
  }
  await openHistoricalDate(date);
}

function updateClock() {
  elements.clock.textContent = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).format(new Date());
}

const UP_COLOR = '#d94b43';
const DOWN_COLOR = '#167a63';
const GRID_COLOR = '#edf0ed';
const AXIS_COLOR = '#8b9693';
const MA_DEFS = [
  { period: 5, color: '#e08a2e' },
  { period: 10, color: '#3f6fd8' },
  { period: 30, color: '#8b5cf6' },
  { period: 60, color: '#5d6b7a' }
];
const MODAL = elements['chart-modal'];
let chartRows = null;
let chartWeekly = null;
let chartSegments = [];

async function openChart(code, name) {
  MODAL.hidden = false;
  elements['chart-title'].textContent = `${name} ${code}`;
  elements['chart-status'].textContent = '正在加载日K';
  chartRows = null;
  chartWeekly = null;
  chartSegments = [];
  const archive = historyMode ? historySnapshot?.images?.[code] : null;
  if (archive && Array.isArray(archive.daily) && archive.daily.length > 0) {
    const base = `/api/history/image?date=${encodeURIComponent(historySnapshot.tradeDate)}&code=${encodeURIComponent(code)}`;
    elements['chart-status'].textContent = '存档图片 · 日K / 周K';
    drawArchivedImage(elements['chart-canvas'], `${base}&type=daily`);
    if (Array.isArray(archive.weekly) && archive.weekly.length > 0) {
      drawArchivedImage(elements['chart-canvas-weekly'], `${base}&type=weekly`);
    } else {
      clearCanvas(elements['chart-canvas-weekly']);
    }
    return;
  }
  const stored = historyMode ? historySnapshot?.klines?.[code] : null;
  if (stored && Array.isArray(stored.daily) && stored.daily.length > 0) {
    chartRows = stored.daily;
    chartWeekly = Array.isArray(stored.weekly) ? stored.weekly : [];
    chartSegments = Array.isArray(stored.segments) ? stored.segments : [];
    elements['chart-status'].textContent = `存档日K ${chartRows.length} 日 · 周K ${chartWeekly.length} 周 · 不复权`;
    drawChart(elements['chart-canvas'], chartRows, chartSegments);
    drawChart(elements['chart-canvas-weekly'], chartWeekly, []);
    return;
  }
  try {
    const response = await fetch(`/api/kline?code=${encodeURIComponent(code)}`, { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || '日K获取失败');
    chartRows = payload.klines;
    chartWeekly = Array.isArray(payload.weekly) ? payload.weekly : [];
    chartSegments = Array.isArray(payload.segments) ? payload.segments : [];
    elements['chart-status'].textContent = `日K ${chartRows.length} 日 · 周K ${chartWeekly.length} 周 · 不复权`;
    drawChart(elements['chart-canvas'], chartRows, chartSegments);
    drawChart(elements['chart-canvas-weekly'], chartWeekly, []);
  } catch (error) {
    elements['chart-status'].textContent = error.message;
    [elements['chart-canvas'], elements['chart-canvas-weekly']].forEach((canvas) => {
      canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    });
  }
}

function closeChart() {
  MODAL.hidden = true;
}

function clearCanvas(canvas) {
  canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
}

function drawArchivedImage(canvas, url) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 40 || height < 80) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  const image = new Image();
  image.onload = () => {
    const scale = Math.min(width / image.width, height / image.height);
    const drawWidth = image.width * scale;
    const drawHeight = image.height * scale;
    ctx.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  };
  image.onerror = () => {
    elements['chart-status'].textContent = '存档图片加载失败';
  };
  image.src = url;
}

function movingAverageSeries(rows, period) {
  const series = new Array(rows.length).fill(null);
  let sum = 0;
  for (let index = 0; index < rows.length; index += 1) {
    sum += rows[index].close;
    if (index >= period) sum -= rows[index - period].close;
    if (index >= period - 1) series[index] = sum / period;
  }
  return series;
}

function drawChart(canvas, rows, segments = []) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!rows.length || width < 40 || height < 80) return;

  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const left = 6;
  const right = 54;
  const top = 26;
  const bottom = 20;
  const plotWidth = width - left - right;
  const usableHeight = height - top - bottom;
  const volumeHeight = Math.max(34, usableHeight * 0.22);
  const priceBottom = top + usableHeight - volumeHeight - 14;

  let highest = Math.max(...rows.map((row) => row.high));
  let lowest = Math.min(...rows.map((row) => row.low));
  if (!Number.isFinite(highest) || !Number.isFinite(lowest)) return;
  const padding = Math.max((highest - lowest) * 0.06, 0.01);
  highest += padding;
  lowest -= padding;
  const maxVolume = Math.max(...rows.map((row) => row.volume)) || 1;

  const step = plotWidth / rows.length;
  const bodyWidth = Math.max(1.5, Math.min(10, step * 0.62));
  const xOf = (index) => left + step * (index + 0.5);
  const yOf = (value) => priceBottom - ((value - lowest) / (highest - lowest)) * (priceBottom - top);
  const volumeY = (value) => top + usableHeight - (value / maxVolume) * volumeHeight;

  ctx.font = '10px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.strokeStyle = GRID_COLOR;
  ctx.lineWidth = 1;
  for (let index = 0; index <= 4; index += 1) {
    const value = highest - ((highest - lowest) / 4) * index;
    const y = yOf(value);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + plotWidth, y);
    ctx.stroke();
    ctx.fillStyle = AXIS_COLOR;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(value.toFixed(2), left + plotWidth + 8, y);
  }

  if (segments.length > 0) {
    ctx.save();
    ctx.fillStyle = 'rgba(224, 138, 46, 0.10)';
    ctx.strokeStyle = 'rgba(224, 138, 46, 0.55)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const segment of segments) {
      const x1 = xOf(segment.start) - step / 2;
      const x2 = xOf(segment.end) + step / 2;
      ctx.fillRect(x1, top, x2 - x1, usableHeight);
      ctx.strokeRect(x1, top, x2 - x1, usableHeight);
    }
    ctx.restore();
  }

  rows.forEach((row, index) => {
    const rising = row.close >= row.open;
    const x = xOf(index);
    ctx.strokeStyle = rising ? UP_COLOR : DOWN_COLOR;
    ctx.fillStyle = rising ? UP_COLOR : DOWN_COLOR;
    ctx.beginPath();
    ctx.moveTo(x, yOf(row.high));
    ctx.lineTo(x, yOf(row.low));
    ctx.stroke();
    const bodyTop = yOf(Math.max(row.open, row.close));
    const bodyBottom = yOf(Math.min(row.open, row.close));
    ctx.fillRect(x - bodyWidth / 2, bodyTop, bodyWidth, Math.max(1, bodyBottom - bodyTop));

    const volumeTop = volumeY(row.volume);
    ctx.globalAlpha = 0.5;
    ctx.fillRect(x - bodyWidth / 2, volumeTop, bodyWidth, top + usableHeight - volumeTop);
    ctx.globalAlpha = 1;
  });

  const maSeries = MA_DEFS.map(({ period, color }) => ({
    color,
    values: movingAverageSeries(rows, period)
  }));
  ctx.lineWidth = 1.3;
  for (const { color, values } of maSeries) {
    ctx.strokeStyle = color;
    ctx.beginPath();
    let started = false;
    values.forEach((value, index) => {
      if (value === null) return;
      const x = xOf(index);
      const y = yOf(value);
      if (started) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
        started = true;
      }
    });
    if (started) ctx.stroke();
  }

  ctx.font = '10px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  let legendX = left + 4;
  maSeries.forEach(({ color, values }, index) => {
    const latest = values[values.length - 1];
    const label = `MA${MA_DEFS[index].period} ${latest === null ? '—' : latest.toFixed(2)}`;
    ctx.fillStyle = color;
    ctx.fillText(label, legendX, top - 18);
    legendX += ctx.measureText(label).width + 12;
  });

  ctx.fillStyle = AXIS_COLOR;
  ctx.textBaseline = 'top';
  [0, Math.floor(rows.length / 2), rows.length - 1].forEach((index, position) => {
    ctx.textAlign = position === 0 ? 'left' : position === 2 ? 'right' : 'center';
    const x = position === 0 ? left : position === 2 ? left + plotWidth : xOf(index);
    ctx.fillText(rows[index].date, x, height - bottom + 6);
  });
}

elements['results-body'].addEventListener('click', (event) => {
  const row = event.target.closest('.stock-row');
  if (row) openChart(row.dataset.code, row.dataset.name);
});
elements['chart-close'].addEventListener('click', closeChart);
MODAL.addEventListener('click', (event) => {
  if (event.target.dataset.chartClose) closeChart();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !MODAL.hidden) closeChart();
});
window.addEventListener('resize', () => {
  if (MODAL.hidden) return;
  if (chartRows) drawChart(elements['chart-canvas'], chartRows, chartSegments);
  if (chartWeekly) drawChart(elements['chart-canvas-weekly'], chartWeekly, []);
});

elements['refresh-button'].addEventListener('click', () => {
  void requestScreen();
});
elements['history-date'].addEventListener('change', () => {
  dateTouched = true;
});
elements['push-button'].addEventListener('click', requestPush);
elements['history-select'].addEventListener('change', (event) => {
  void loadHistory(event.target.value);
});
elements['copy-codes'].addEventListener('click', copyAllCodes);
setInterval(updateClock, 1000);
updateClock();
elements['history-date'].max = shanghaiToday();
loadStatus();
loadHistoryDates();
