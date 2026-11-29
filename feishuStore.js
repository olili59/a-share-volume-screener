'use strict';

const FIELDS = {
  date: '交易日期',
  code: '代码',
  name: '名称',
  close: '收盘价',
  changePercent: '当日涨幅',
  turnoverRate: '换手率',
  volumeRatio: '放量倍数',
  averageClose: '收盘价前5日均价',
  maxRisePercent: '近期最大连涨',
  turnoverToCapRatio: '成交额占5日均市值',
  score: '综合分',
  industry: '板块',
  dailyImage: '日K图',
  weeklyImage: '周K图'
};

function text(value) {
  return value === null || value === undefined ? '' : String(value);
}

function numberFrom(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function createFeishuStore(options) {
  const {
    appId,
    appSecret,
    appToken,
    tableId,
    fetchImpl = fetch,
    host = 'https://open.feishu.cn'
  } = options;
  if (!appId || !appSecret || !appToken || !tableId) {
    throw new Error('飞书多维表格配置不完整');
  }

  const recordsUrl = `${host}/open-apis/bitable/v1/apps/${appToken}/tables/${tableId}/records`;
  let cachedToken = null;
  let expiresAt = 0;

  async function tenantToken() {
    if (cachedToken && Date.now() < expiresAt) return cachedToken;
    const response = await fetchImpl(`${host}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret })
    });
    const payload = await response.json();
    if (payload.code !== 0) throw new Error(`飞书鉴权失败：${payload.msg || payload.code}`);
    cachedToken = payload.tenant_access_token;
    expiresAt = Date.now() + Math.max(60, Number(payload.expire) - 120) * 1000;
    return cachedToken;
  }

  async function request(url, init = {}) {
    const response = await fetchImpl(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${await tenantToken()}`,
        ...(init.headers || {})
      }
    });
    const payload = await response.json();
    if (payload.code !== 0) throw new Error(`飞书接口失败：${payload.msg || payload.code}`);
    return payload.data;
  }

  async function listRecords(filter) {
    const items = [];
    let pageToken = '';
    for (let page = 0; page < 40; page += 1) {
      const query = new URLSearchParams({ page_size: '500' });
      if (filter) query.set('filter', filter);
      if (pageToken) query.set('page_token', pageToken);
      const data = await request(`${recordsUrl}?${query}`);
      items.push(...(data.items || []));
      if (!data.has_more) break;
      pageToken = data.page_token || '';
      if (!pageToken) break;
    }
    return items;
  }

  async function clearDate(date) {
    const items = await listRecords(`CurrentValue.[${FIELDS.date}]="${date}"`);
    const ids = items.map((item) => item.record_id).filter(Boolean);
    for (let index = 0; index < ids.length; index += 100) {
      await request(`${recordsUrl}/batch_delete`, {
        method: 'POST',
        body: JSON.stringify({ records: ids.slice(index, index + 100) })
      });
    }
  }

  async function uploadImage(buffer, fileName) {
    const form = new FormData();
    form.append('file_name', fileName);
    form.append('parent_type', 'bitable_image');
    form.append('parent_node', appToken);
    form.append('size', String(buffer.length));
    form.append('file', new Blob([buffer], { type: 'image/png' }), fileName);
    const response = await fetchImpl(`${host}/open-apis/drive/v1/medias/upload_all`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await tenantToken()}` },
      body: form
    });
    const payload = await response.json();
    if (payload.code !== 0) throw new Error(`飞书图片上传失败：${payload.msg || payload.code}`);
    return payload.data.file_token;
  }

  async function save(record) {
    const date = String(record?.tradeDate || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('交易日期格式不合法');
    await clearDate(date);

    const results = Array.isArray(record.results) ? record.results : [];
    const images = record.images || {};
    const rows = [];
    for (const stock of results) {
      const image = images[stock.code] || null;
      const dailyImage = [];
      const weeklyImage = [];
      for (const [key, target] of [['daily', dailyImage], ['weekly', weeklyImage]]) {
        if (!image || !image[key]) continue;
        try {
          const token = await uploadImage(image[key].buffer, image[key].fileName);
          target.push({ file_token: token });
        } catch (error) {
          console.error(`[存档] ${stock.code} ${key} 图片上传失败：${error.message}`);
        }
      }
      rows.push({
        fields: {
          [FIELDS.date]: date,
          [FIELDS.code]: text(stock.code),
          [FIELDS.name]: text(stock.name),
          [FIELDS.close]: text(stock.close),
          [FIELDS.changePercent]: text(stock.changePercent),
          [FIELDS.turnoverRate]: text(stock.turnoverRate),
          [FIELDS.volumeRatio]: text(stock.volumeRatio),
          [FIELDS.averageClose]: text(stock.averageClose),
          [FIELDS.maxRisePercent]: text(stock.maxRisePercent),
          [FIELDS.turnoverToCapRatio]: text(stock.turnoverToCapRatio),
          [FIELDS.score]: text(stock.score),
          [FIELDS.industry]: text(stock.industry || '其他'),
          [FIELDS.dailyImage]: dailyImage,
          [FIELDS.weeklyImage]: weeklyImage
        }
      });
    }

    for (let index = 0; index < rows.length; index += 100) {
      await request(`${recordsUrl}/batch_create`, {
        method: 'POST',
        body: JSON.stringify({ records: rows.slice(index, index + 100) })
      });
    }
  }

  async function read(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('交易日期格式不合法');
    const items = await listRecords(`CurrentValue.[${FIELDS.date}]="${date}"`);
    if (items.length === 0) {
      const error = new Error('该交易日暂无存档');
      error.code = 'ENOENT';
      throw error;
    }

    const results = items.map(({ fields }) => ({
      code: text(fields[FIELDS.code]),
      name: text(fields[FIELDS.name]),
      close: numberFrom(fields[FIELDS.close]),
      changePercent: numberFrom(fields[FIELDS.changePercent]),
      turnoverRate: numberFrom(fields[FIELDS.turnoverRate]),
      volumeRatio: numberFrom(fields[FIELDS.volumeRatio]),
      averageClose: numberFrom(fields[FIELDS.averageClose]),
      maxRisePercent: numberFrom(fields[FIELDS.maxRisePercent]),
      turnoverToCapRatio: numberFrom(fields[FIELDS.turnoverToCapRatio]),
      score: numberFrom(fields[FIELDS.score]),
      industry: text(fields[FIELDS.industry]) || null
    })).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

    const images = {};
    for (const { fields } of items) {
      const code = text(fields[FIELDS.code]);
      const attachments = (key) => (Array.isArray(fields[key]) ? fields[key] : [])
        .map((item) => ({ token: item.file_token, name: item.name || '' }))
        .filter((item) => Boolean(item.token));
      images[code] = {
        daily: attachments(FIELDS.dailyImage),
        weekly: attachments(FIELDS.weeklyImage)
      };
    }

    return { tradeDate: date, results, images };
  }

  async function downloadImage(fileToken) {
    const response = await fetchImpl(`${host}/open-apis/drive/v1/medias/${fileToken}/download`, {
      headers: { Authorization: `Bearer ${await tenantToken()}` }
    });
    if (!response.ok) throw new Error(`飞书图片下载失败：HTTP ${response.status}`);
    return {
      contentType: response.headers.get('content-type') || 'image/png',
      buffer: Buffer.from(await response.arrayBuffer())
    };
  }

  async function list() {
    const items = await listRecords(null);
    const dates = new Set();
    for (const { fields } of items) {
      const date = text(fields[FIELDS.date]);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) dates.add(date);
    }
    return [...dates].sort().reverse();
  }

  return { save, read, list, downloadImage, supportsImages: true };
}

module.exports = { createFeishuStore };
