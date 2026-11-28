'use strict';

const crypto = require('node:crypto');

function createSignature(timestamp, secret) {
  return crypto
    .createHmac('sha256', `${timestamp}\n${secret}`)
    .update('')
    .digest('base64');
}

function formatNumber(value) {
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 0 });
}

function formatRatio(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—';
}

function createMessages(tradeDate, results, batchSize = 20, previousCodes = null) {
  const batches = [];
  for (let index = 0; index < results.length; index += batchSize) {
    batches.push(results.slice(index, index + batchSize));
  }
  if (batches.length === 0) batches.push([]);

  const messages = batches.map((batch, index) => {
    const lines = [
      `A股放量上涨选股｜${tradeDate}`,
      `共 ${results.length} 只符合：当日成交量 ≥ 前5日均量的2倍、当日收涨、收盘价高于前5个交易日均价、非连板，且前6至50个交易日内出现过连涨累计超10%。`,
      `批次 ${index + 1}/${batches.length}`
    ];
    if (batch.length === 0) {
      lines.push('今日无符合条件的股票。');
    } else {
      for (const stock of batch) {
        lines.push(
          `${stock.code} ${stock.name}｜收盘 ${stock.close.toFixed(2)}｜涨幅 ${stock.changePercent.toFixed(2)}%｜量比 ${stock.volumeRatio.toFixed(2)}｜成交额/5日均市值 ${formatRatio(stock.turnoverToCapRatio)}｜成交量 ${formatNumber(stock.volume)}手`
        );
      }
    }
    lines.push('数据来自公开行情，仅供研究，不构成投资建议。');
    return lines.join('\n');
  });

  if (previousCodes && previousCodes.size > 0) {
    const overlap = results.filter((stock) => previousCodes.has(stock.code));
    if (overlap.length > 0) {
      const lines = [
        `与上一交易日重合｜${tradeDate}`,
        `以下 ${overlap.length} 只股票上一交易日推送中也出现：`
      ];
      for (const stock of overlap) {
        lines.push(
          `${stock.code} ${stock.name}｜收盘 ${stock.close.toFixed(2)}｜涨幅 ${stock.changePercent.toFixed(2)}%｜量比 ${stock.volumeRatio.toFixed(2)}｜成交额/5日均市值 ${formatRatio(stock.turnoverToCapRatio)}`
        );
      }
      lines.push('数据来自公开行情，仅供研究，不构成投资建议。');
      messages.push(lines.join('\n'));
    }
  }

  return messages;
}

async function sendReport(options) {
  const {
    tradeDate,
    results,
    webhookUrl,
    secret,
    fetchImpl = fetch,
    now = () => new Date(),
    sentKeys = new Set(),
    previousCodes = null,
    batchSize = 20
  } = options;
  if (!webhookUrl) return { sent: 0, skipped: 0, configured: false };

  const messages = createMessages(tradeDate, results, batchSize, previousCodes);
  let sent = 0;
  let skipped = 0;

  for (let index = 0; index < messages.length; index += 1) {
    const key = `${tradeDate}:${index + 1}`;
    if (sentKeys.has(key)) {
      skipped += 1;
      continue;
    }

    const body = {
      msg_type: 'text',
      content: { text: messages[index] }
    };
    if (secret) {
      const timestamp = Math.floor(now().getTime() / 1000);
      body.timestamp = String(timestamp);
      body.sign = createSignature(timestamp, secret);
    }

    const response = await fetchImpl(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`飞书返回HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.code !== 0 && payload.StatusCode !== 0) {
      throw new Error(`飞书推送失败：${payload.msg || payload.StatusMessage || '未知响应'}`);
    }
    sentKeys.add(key);
    sent += 1;
  }

  return { sent, skipped, configured: true };
}

module.exports = { createMessages, createSignature, sendReport };
