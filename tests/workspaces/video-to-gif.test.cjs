const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');
const { applyPalette, GIFEncoder, quantize } = require('gifenc');

const sourcePath = path.resolve(__dirname, '../../src/features/video-to-gif/settings.ts');
const compiled = ts.transpileModule(readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const settings = { exports: {} };
new Function('require', 'module', 'exports', compiled)((name) => require(name), settings, settings.exports);

const encoderPath = path.resolve(__dirname, '../../src/features/video-to-gif/encode.ts');
const encoderCompiled = ts.transpileModule(readFileSync(encoderPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const encoder = { exports: {} };
new Function('require', 'module', 'exports', encoderCompiled)((name) => name === './settings' ? settings.exports : require(name), encoder, encoder.exports);

test('GIF dimensions preserve aspect ratio and cap 480p and 720p output', () => {
  assert.deepEqual(settings.exports.getGifDimensions(1920, 1080, '720p'), { width: 1280, height: 720 });
  assert.deepEqual(settings.exports.getGifDimensions(1920, 1080, '480p'), { width: 854, height: 480 });
  assert.deepEqual(settings.exports.getGifDimensions(540, 960, '720p'), { width: 540, height: 960 });
  assert.deepEqual(settings.exports.getGifDimensions(640, 360, 'original'), { width: 640, height: 360 });
});

test('GIF frame count and approximate size use selected duration and frame rate', () => {
  assert.equal(settings.exports.getGifFrameCount(15, 15), 225);
  assert.deepEqual(settings.exports.estimateGifSize(1280, 720, 15, 15), {
    minimumBytes: 49766400,
    maximumBytes: 149299200,
  });
});

test('GIF conversion duration and estimated output caps are exposed to the interface', () => {
  assert.equal(settings.exports.maxGifDurationSeconds, 30);
  assert.equal(settings.exports.maxGifEstimatedBytes, 200_000_000);
});

test('GIF encoder produces a valid animated GIF stream from RGBA pixels', () => {
  const pixels = new Uint8ClampedArray([
    255, 0, 0, 255, 0, 255, 0, 255,
    0, 0, 255, 255, 255, 255, 255, 255,
  ]);
  const palette = quantize(pixels, 256, { format: 'rgb565' });
  const gif = GIFEncoder();
  gif.writeFrame(applyPalette(pixels, palette, 'rgb565'), 2, 2, { palette, repeat: 0, delay: 100 });
  gif.writeFrame(applyPalette(pixels, palette, 'rgb565'), 2, 2, { delay: 100 });
  gif.finish();

  assert.equal(Buffer.from(gif.bytes().subarray(0, 6)).toString(), 'GIF89a');
});

test('video frame extraction and GIF encoding complete with browser media APIs', async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalMediaElement = globalThis.HTMLMediaElement;

  class FakeVideo extends EventTarget {
    duration = 0.2;
    videoWidth = 2;
    videoHeight = 2;
    readyState = 2;
    seeking = false;
    _currentTime = 0;

    get currentTime() { return this._currentTime; }
    set currentTime(value) {
      this._currentTime = value;
      this.seeking = true;
      setTimeout(() => {
        this.seeking = false;
        this.dispatchEvent(new Event('seeked'));
      }, 0);
    }
  }

  const fakeContext = {
    drawImage() {},
    getImageData() {
      return { data: new Uint8ClampedArray([
        255, 0, 0, 255, 0, 255, 0, 255,
        0, 0, 255, 255, 255, 255, 255, 255,
      ]) };
    },
  };

  globalThis.window = { setTimeout, clearTimeout };
  globalThis.document = { createElement: () => ({ getContext: () => fakeContext }) };
  globalThis.HTMLMediaElement = { HAVE_CURRENT_DATA: 2 };

  try {
    const progress = [];
    const blob = await encoder.exports.encodeVideoToGif(
      new FakeVideo(),
      { frameRate: 10, resolution: 'original' },
      new AbortController().signal,
      (value) => progress.push(value),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());

    assert.equal(blob.type, 'image/gif');
    assert.equal(Buffer.from(bytes.subarray(0, 6)).toString(), 'GIF89a');
    assert.equal(progress.at(-1), 1);
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalMediaElement === undefined) delete globalThis.HTMLMediaElement;
    else globalThis.HTMLMediaElement = originalMediaElement;
  }
});
