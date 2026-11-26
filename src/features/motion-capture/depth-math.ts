/** Pure depth operations shared by the worker and numerical regression tests. */
export function containRect(width: number, height: number, targetWidth: number, targetHeight: number) {
  const scale = Math.min(targetWidth / width, targetHeight / height);
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  return { x: Math.floor((targetWidth - w) / 2), y: Math.floor((targetHeight - h) / 2), width: w, height: h };
}

export function cropDepth(data: Float32Array, modelWidth: number, rect: ReturnType<typeof containRect>) {
  const result = new Float32Array(rect.width * rect.height);
  for (let y = 0; y < rect.height; y++) result.set(data.subarray((y + rect.y) * modelWidth + rect.x, (y + rect.y) * modelWidth + rect.x + rect.width), y * rect.width);
  return result;
}

/** Match the same frames in two windows; never blend different motion positions. */
export function alignDepthWindows(current: Float32Array[], previous: Float32Array[]) {
  let xSum = 0, ySum = 0, xxSum = 0, xySum = 0, count = 0;
  for (let frame = 0; frame < previous.length; frame++) {
    const x = current[frame], y = previous[frame];
    for (let index = 0; index < x.length; index += 31) {
      xSum += x[index]; ySum += y[index]; xxSum += x[index] ** 2; xySum += x[index] * y[index]; count++;
    }
  }
  const denominator = count * xxSum - xSum ** 2;
  const scale = denominator > 1e-8 ? (count * xySum - xSum * ySum) / denominator : 1;
  if (!Number.isFinite(scale) || scale < 0.1 || scale > 10 || !count) return;
  const shift = (ySum - scale * xSum) / count;
  for (const frame of current) for (let i = 0; i < frame.length; i++) frame[i] = Math.max(0, frame[i] * scale + shift);
  for (let frame = 0; frame < previous.length; frame++) {
    const weight = (frame + 1) / (previous.length + 1);
    for (let i = 0; i < current[frame].length; i++) current[frame][i] = previous[frame][i] * (1 - weight) + current[frame][i] * weight;
  }
}

export function quantizeDepth(depth: Float32Array) {
  let low = Infinity, high = -Infinity;
  for (const value of depth) {
    if (!Number.isFinite(value)) throw new Error('深度模型返回了无效画面，请降低精度后重试。');
    low = Math.min(low, value); high = Math.max(high, value);
  }
  const range = high - low || 1;
  const values = new Uint16Array(depth.length);
  for (let i = 0; i < depth.length; i++) values[i] = Math.round((depth[i] - low) / range * 65535);
  return { values, low, high };
}

export function grayPixels(values: Uint16Array, frame: { low: number; high: number }, limits: [number, number], contrast: number, invert: boolean) {
  const pixels = new Uint8ClampedArray(values.length * 4);
  const range = limits[1] - limits[0];
  for (let i = 0; i < values.length; i++) {
    const depth = frame.low + values[i] / 65535 * (frame.high - frame.low);
    let gray = range > 1e-8 ? (depth - limits[0]) / range : 0.5;
    gray = Math.max(0, Math.min(1, (gray - 0.5) * contrast + 0.5));
    if (invert) gray = 1 - gray;
    const offset = i * 4;
    pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = Math.round(gray * 255);
    pixels[offset + 3] = 255;
  }
  return pixels;
}

export function shotLimits(samples: number[]): [number, number] {
  samples.sort((a, b) => a - b);
  return [samples[Math.floor((samples.length - 1) * 0.005)] ?? 0, samples[Math.floor((samples.length - 1) * 0.995)] ?? 1];
}

export function isSceneCut(previous: Uint8ClampedArray, current: Uint8ClampedArray) {
  let difference = 0;
  const oldHistogram = new Float32Array(32), newHistogram = new Float32Array(32);
  for (let i = 0; i < current.length; i += 4) {
    const oldGray = (previous[i] + previous[i + 1] + previous[i + 2]) / 3;
    const newGray = (current[i] + current[i + 1] + current[i + 2]) / 3;
    difference += (Math.abs(previous[i] - current[i]) + Math.abs(previous[i + 1] - current[i + 1]) + Math.abs(previous[i + 2] - current[i + 2])) / 3;
    oldHistogram[Math.floor(oldGray / 8)]++; newHistogram[Math.floor(newGray / 8)]++;
  }
  const count = current.length / 4;
  let similarity = 0;
  for (let i = 0; i < 32; i++) similarity += Math.sqrt(oldHistogram[i] * newHistogram[i]) / count;
  const meanDifference = difference / count;
  return meanDifference > 65 || (meanDifference > 25 && Math.sqrt(Math.max(0, 1 - similarity)) > 0.45);
}
