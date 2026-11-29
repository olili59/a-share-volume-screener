'use strict';

const { getPreviousTradingDay } = require('./backfill');

/**
 * 璁＄畻褰撴棩鍏ラ€夎偂绁ㄤ笌鍓?N 涓氦鏄撴棩鍏ラ€夎偂绁ㄧ殑浜ら泦锛岃繑鍥?5 琛屾眹鎬伙紙姣忚涓€涓亸绉伙級锛? *   2026-11-27-1锛?02728 鐗逛竴鑽笟銆?02949 鍗庨槼鍥介檯銆?00499 绉戣揪鍒堕€? *   2026-11-27-2锛?03949 闆緳闆嗗洟
 *   2026-11-27-3锛氭棤
 *   ...
 * 鍚勮浠ユ崲琛岃繛鎺ャ€俙-N` 琛ㄧず涓庡墠 N 涓氦鏄撴棩鐨勪氦闆嗭紱鏃犱氦闆嗘樉绀恒€屾棤銆嶃€? *
 * @param {object} options
 * @param {string} options.tradeDate 褰撴棩浜ゆ槗鏃?YYYY-MM-DD
 * @param {Array<{code:string,name?:string}>} options.results 褰撴棩鍏ラ€夎偂绁? * @param {{read:function}} options.store 瀛樻。瀛樺偍
 * @param {function} [options.fetchImpl] 鎶撳彇瀹炵幇锛堥€忎紶缁?getPreviousTradingDay锛? * @param {number} [options.lookbackDays=5] 鍥炴函浜ゆ槗鏃ユ暟閲? * @param {function} [options.getPreviousTradingDayImpl] 鍙敞鍏ョ殑鍙栦笂涓€浜ゆ槗鏃ュ嚱鏁帮紙娴嬭瘯鐢級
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
      lines.push(`${tradeDate}-${offset}锛氭棤`);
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
    lines.push(`${tradeDate}-${offset}锛?{overlapped.length > 0 ? overlapped.join('銆?) : '鏃?}`);
    cursor = previous;
  }

  return lines.join('\n');
}

module.exports = { buildOverlapSummary };
