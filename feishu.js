'use strict';

const crypto = require('node:crypto');

function createSignature(timestamp, secret) {
  return crypto
    .createHmac('sha256', `${timestamp}\n${secret}`)
    .update('')
    .digest('base64');
}

function createMessages(tradeDate, results, batchSize = 20, overlapSummary) {
  const batches = [];
  for (let index = 0; index < results.length; index += batchSize) {
    batches.push(results.slice(index, index + batchSize));
  }
  if (batches.length === 0) batches.push([]);

  const messages = batches.map((batch, index) => {
    const lines = [`A鑲℃斁閲忎笂娑ㄩ€夎偂锝?{tradeDate}`];
    const countLine = `鍏卞叆閫?${results.length} 鍙猔;
    lines.push(batches.length > 1 ? `${countLine}锛堢${index + 1}鎵?鍏?{batches.length}鎵癸級` : countLine);
    if (batch.length === 0) {
      lines.push('浠婃棩鏃犵鍚堟潯浠剁殑鑲＄エ銆?);
    } else {
      for (const stock of batch) {
        lines.push(`${stock.code} ${stock.name}`);
      }
    }
    return lines.join('\n');
  });

  if (typeof overlapSummary === 'string' && overlapSummary.length > 0) {
    messages.push(`鍓?浜ゆ槗鏃ヤ氦闆哱n${overlapSummary}`);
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
    batchSize = 20,
    overlapSummary
  } = options;
  if (!webhookUrl) return { sent: 0, skipped: 0, configured: false };

  const messages = createMessages(tradeDate, results, batchSize, overlapSummary);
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
    if (!response.ok) throw new Error(`椋炰功杩斿洖HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.code !== 0 && payload.StatusCode !== 0) {
      throw new Error(`椋炰功鎺ㄩ€佸け璐ワ細${payload.msg || payload.StatusMessage || '鏈煡鍝嶅簲'}`);
    }
    sentKeys.add(key);
    sent += 1;
  }

  return { sent, skipped, configured: true };
}

module.exports = { createMessages, createSignature, sendReport };
