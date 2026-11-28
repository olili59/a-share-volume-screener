'use strict';

const zlib = require('node:zlib');

const WIDTH = 880;
const HEIGHT = 400;
const UP_COLOR = [217, 75, 67];
const DOWN_COLOR = [22, 122, 99];
const GRID_COLOR = [237, 240, 237];
const AXIS_COLOR = [139, 150, 147];
const SEGMENT_FILL = [224, 138, 46, 0.1];
const SEGMENT_LINE = [224, 138, 46, 0.55];
const MA_DEFS = [
  { period: 5, color: [224, 138, 46] },
  { period: 10, color: [63, 111, 216] },
  { period: 30, color: [139, 92, 246] },
  { period: 60, color: [93, 107, 122] }
];

const FONT = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '01110', '00000', '00000', '00000'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000']
};

function crc32(buffer) {
  let crc = 0xFFFFFFFF;
  for (let index = 0; index < buffer.length; index += 1) {
    crc ^= buffer[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw[row * (stride + 1)] = 0;
    rgba.copy(raw, row * (stride + 1) + 1, row * stride, (row + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

class Raster {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = Buffer.alloc(width * height * 4);
    this.data.fill(0xFF);
  }

  blend(x, y, color) {
    const px = Math.round(x);
    const py = Math.round(y);
    if (px < 0 || py < 0 || px >= this.width || py >= this.height) return;
    const [r, g, b, alpha = 1] = color;
    const offset = (py * this.width + px) * 4;
    if (alpha >= 1) {
      this.data[offset] = r;
      this.data[offset + 1] = g;
      this.data[offset + 2] = b;
      return;
    }
    this.data[offset] = Math.round(this.data[offset] * (1 - alpha) + r * alpha);
    this.data[offset + 1] = Math.round(this.data[offset + 1] * (1 - alpha) + g * alpha);
    this.data[offset + 2] = Math.round(this.data[offset + 2] * (1 - alpha) + b * alpha);
  }

  fillRect(x, y, width, height, color) {
    const x1 = Math.round(x);
    const y1 = Math.round(y);
    for (let row = y1; row < y1 + Math.round(height); row += 1) {
      for (let col = x1; col < x1 + Math.round(width); col += 1) {
        this.blend(col, row, color);
      }
    }
  }

  line(x1, y1, x2, y2, color) {
    let x = Math.round(x1);
    let y = Math.round(y1);
    const endX = Math.round(x2);
    const endY = Math.round(y2);
    const dx = Math.abs(endX - x);
    const dy = Math.abs(endY - y);
    const stepX = x < endX ? 1 : -1;
    const stepY = y < endY ? 1 : -1;
    let error = dx - dy;
    for (;;) {
      this.blend(x, y, color);
      if (x === endX && y === endY) break;
      const double = error * 2;
      if (double > -dy) {
        error -= dy;
        x += stepX;
      }
      if (double < dx) {
        error += dx;
        y += stepY;
      }
    }
  }

  dashedLine(x1, y1, x2, y2, color, dash = 4, gap = 3) {
    const length = Math.hypot(x2 - x1, y2 - y1);
    const step = dash + gap;
    for (let offset = 0; offset < length; offset += step) {
      const end = Math.min(offset + dash, length);
      const startRatio = offset / length;
      const endRatio = end / length;
      this.line(
        x1 + (x2 - x1) * startRatio,
        y1 + (y2 - y1) * startRatio,
        x1 + (x2 - x1) * endRatio,
        y1 + (y2 - y1) * endRatio,
        color
      );
    }
  }

  text(value, x, y, color) {
    let cursor = Math.round(x);
    for (const char of String(value)) {
      const glyph = FONT[char] || FONT[' '];
      for (let row = 0; row < glyph.length; row += 1) {
        for (let col = 0; col < 5; col += 1) {
          if (glyph[row][col] === '1') this.blend(cursor + col, y + row, color);
        }
      }
      cursor += 6;
    }
  }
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

function renderChart(rows, segments = []) {
  const canvas = new Raster(WIDTH, HEIGHT);
  if (!Array.isArray(rows) || rows.length === 0) return encodePng(WIDTH, HEIGHT, canvas.data);

  const left = 8;
  const right = 66;
  const top = 28;
  const bottom = 24;
  const plotWidth = WIDTH - left - right;
  const usableHeight = HEIGHT - top - bottom;
  const volumeHeight = Math.max(34, usableHeight * 0.22);
  const priceBottom = top + usableHeight - volumeHeight - 14;

  let highest = Math.max(...rows.map((row) => Number(row.high)));
  let lowest = Math.min(...rows.map((row) => Number(row.low)));
  if (!Number.isFinite(highest) || !Number.isFinite(lowest)) return encodePng(WIDTH, HEIGHT, canvas.data);
  const padding = Math.max((highest - lowest) * 0.06, 0.01);
  highest += padding;
  lowest -= padding;
  const maxVolume = Math.max(...rows.map((row) => Number(row.volume) || 0)) || 1;

  const step = plotWidth / rows.length;
  const bodyWidth = Math.max(1.5, Math.min(10, step * 0.62));
  const xOf = (index) => left + step * (index + 0.5);
  const yOf = (value) => priceBottom - ((value - lowest) / (highest - lowest)) * (priceBottom - top);
  const volumeY = (value) => top + usableHeight - (value / maxVolume) * volumeHeight;

  for (let index = 0; index <= 4; index += 1) {
    const value = highest - ((highest - lowest) / 4) * index;
    const y = yOf(value);
    canvas.line(left, y, left + plotWidth, y, GRID_COLOR);
    canvas.text(value.toFixed(2), left + plotWidth + 6, Math.round(y) - 3, AXIS_COLOR);
  }

  for (const segment of segments) {
    const x1 = xOf(segment.start) - step / 2;
    const x2 = xOf(segment.end) + step / 2;
    canvas.fillRect(x1, top, x2 - x1, usableHeight, SEGMENT_FILL);
    canvas.dashedLine(x1, top, x2, top, SEGMENT_LINE);
    canvas.dashedLine(x1, top + usableHeight, x2, top + usableHeight, SEGMENT_LINE);
    canvas.dashedLine(x1, top, x1, top + usableHeight, SEGMENT_LINE);
    canvas.dashedLine(x2, top, x2, top + usableHeight, SEGMENT_LINE);
  }

  rows.forEach((row, index) => {
    const rising = Number(row.close) >= Number(row.open);
    const color = rising ? UP_COLOR : DOWN_COLOR;
    const x = xOf(index);
    canvas.line(x, yOf(Number(row.high)), x, yOf(Number(row.low)), color);
    const bodyTop = yOf(Math.max(Number(row.open), Number(row.close)));
    const bodyBottom = yOf(Math.min(Number(row.open), Number(row.close)));
    canvas.fillRect(x - bodyWidth / 2, bodyTop, bodyWidth, Math.max(1, bodyBottom - bodyTop), color);
    const volumeTop = volumeY(Number(row.volume) || 0);
    canvas.fillRect(
      x - bodyWidth / 2,
      volumeTop,
      bodyWidth,
      top + usableHeight - volumeTop,
      [color[0], color[1], color[2], 0.5]
    );
  });

  const maSeries = MA_DEFS.map(({ period, color }) => ({
    color,
    values: movingAverageSeries(rows, period)
  }));
  for (const { color, values } of maSeries) {
    let previous = null;
    values.forEach((value, index) => {
      if (value === null) return;
      const point = { x: xOf(index), y: yOf(value) };
      if (previous) canvas.line(previous.x, previous.y, point.x, point.y, color);
      previous = point;
    });
  }

  let legendX = left + 4;
  maSeries.forEach(({ color, values }, index) => {
    const latest = values[values.length - 1];
    const label = `MA${MA_DEFS[index].period} ${latest === null ? '-' : latest.toFixed(2)}`;
    canvas.text(label, legendX, 8, color);
    legendX += label.length * 6 + 12;
  });

  const marks = [0, Math.floor(rows.length / 2), rows.length - 1];
  marks.forEach((index, position) => {
    const label = String(rows[index].date || '');
    let x = left;
    if (position === 1) x = xOf(index) - (label.length * 6) / 2;
    if (position === 2) x = left + plotWidth - label.length * 6;
    canvas.text(label, x, HEIGHT - bottom + 8, AXIS_COLOR);
  });

  return encodePng(WIDTH, HEIGHT, canvas.data);
}

function createChartImages({ code, daily, weekly, segments }) {
  const images = {};
  if (Array.isArray(daily) && daily.length > 0) {
    images.daily = {
      fileName: `${code}-日K.png`,
      buffer: renderChart(daily.slice(-60), Array.isArray(segments) ? segments : [])
    };
  }
  if (Array.isArray(weekly) && weekly.length > 0) {
    images.weekly = {
      fileName: `${code}-周K.png`,
      buffer: renderChart(weekly.slice(-60), [])
    };
  }
  return images;
}

module.exports = { createChartImages, encodePng, renderChart };
