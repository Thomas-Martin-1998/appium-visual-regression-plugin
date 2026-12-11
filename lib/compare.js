'use strict';

const { PNG } = require('pngjs');
const pixelmatch = require('pixelmatch');

/** Copy the top-left width x height region of `img`. */
function crop(img, width, height) {
  if (img.width === width && img.height === height) return img;
  const out = new PNG({ width, height });
  PNG.bitblt(img, out, 0, 0, width, height, 0, 0);
  return out;
}

/**
 * Compare two PNG buffers.
 * Images of different size are compared on their overlapping (top-left) area; every pixel outside
 * that area counts as different and is painted red in the diff image.
 *
 * @param {Buffer} baselineBuf
 * @param {Buffer} actualBuf
 * @param {{threshold?: number}} [opts]
 * @returns {{diffPixels: number, totalPixels: number, diffPercent: number, width: number, height: number,
 *   sizeMismatch: boolean, diffPng: Buffer}}
 */
function compareImages(baselineBuf, actualBuf, { threshold = 0.1 } = {}) {
  const baseline = PNG.sync.read(baselineBuf);
  const actual = PNG.sync.read(actualBuf);
  const width = Math.max(baseline.width, actual.width);
  const height = Math.max(baseline.height, actual.height);
  const ow = Math.min(baseline.width, actual.width);
  const oh = Math.min(baseline.height, actual.height);
  const sizeMismatch = width !== ow || height !== oh;

  const overlapDiff = new PNG({ width: ow, height: oh });
  let diffPixels = pixelmatch(crop(baseline, ow, oh).data, crop(actual, ow, oh).data, overlapDiff.data, ow, oh, {
    threshold,
    alpha: 0.2,
    diffColor: [255, 0, 0],
    includeAA: false,
  });

  let diff = overlapDiff;
  if (sizeMismatch) {
    diff = new PNG({ width, height });
    for (let i = 0; i < diff.data.length; i += 4) {
      diff.data[i] = 255; diff.data[i + 1] = 0; diff.data[i + 2] = 0; diff.data[i + 3] = 255;
    }
    PNG.bitblt(overlapDiff, diff, 0, 0, ow, oh, 0, 0);
    diffPixels += width * height - ow * oh;
  }

  const totalPixels = width * height;
  const diffPercent = totalPixels ? Math.round((diffPixels / totalPixels) * 100 * 10000) / 10000 : 0;

  return {
    diffPixels,
    totalPixels,
    diffPercent,
    width,
    height,
    sizeMismatch,
    diffPng: PNG.sync.write(diff),
  };
}

/** Width/height of a PNG buffer without decoding the pixels. */
function pngSize(buf) {
  // IHDR chunk: width at byte 16, height at byte 20 (big-endian)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

module.exports = { compareImages, pngSize };
