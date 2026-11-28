'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createChartImages } = require('../chartImage');

function rows(count) {
  return Array.from({ length: count }, (_, index) => ({
    date: `2026-11-${String((index % 28) + 1).padStart(2, '0')}`,
    open: 10 + index * 0.01,
    close: 10.05 + index * 0.01,
    high: 10.2 + index * 0.01,
    low: 9.9 + index * 0.01,
    volume: 1000 + index * 10
  }));
}

test('生成日K与周K的PNG图片', () => {
  const images = createChartImages({
    code: '600000',
    daily: rows(60),
    weekly: rows(60),
    segments: [{ start: 2, end: 3, gain: 0.12 }]
  });
  assert.equal(images.daily.fileName, '600000-日K.png');
  assert.equal(images.weekly.fileName, '600000-周K.png');
  for (const image of [images.daily, images.weekly]) {
    assert.equal(image.buffer.subarray(1, 4).toString('ascii'), 'PNG');
    assert.equal(image.buffer.readUInt32BE(16), 880);
    assert.equal(image.buffer.readUInt32BE(20), 400);
    assert.ok(image.buffer.length > 1000);
  }
});

test('空K线时不生成图片', () => {
  assert.deepEqual(createChartImages({ code: '600000', daily: [], weekly: [] }), {});
});
