'use strict';

const crypto = require('node:crypto');

function createSignature(timestamp, secret) {
  return crypto
    .createHmac('sha256', `${timestamp}\n${secret}`)
    .update('')
    .digest('base64');
}

function createMessages(tradeDate, results, overlapSummary) {
  const head = `${tradeDate} 锝?${results.length} 鍙猔;
  let stockMessage;
  if (results.length === 0) {
    stockMessage = `${head} 锝?浠婃棩鏃犵鍚堟潯浠剁殑鑲＄エ銆俙;
  } else {
    const stockLine = results.map((stock) => `${stock.code} ${stock.name}`).join(' 锝?');
    stockMessage = `${head} 锝?${stockLine}`;
  }

  const messages = [stockMessage];
  if (typeof overlapSummary === 'string' && overlapSummary.length > 0) {
    messages.push(overlapSummary);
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
    overlapSummary
  } = options;
  if (!webhookUrl) return { sent: 0, skipped: 0, configured: false };

  const messages = createMessages(tradeDate, results, overlapSummary);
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
