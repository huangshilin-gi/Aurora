import * as ort from 'onnxruntime-web/webgpu';
import { ALL_FORMATS, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSink, CanvasSource,
  EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, canEncodeAudio, canEncodeVideo } from 'mediabunny';
import { alignDepthWindows, containRect, cropDepth, grayPixels, isSceneCut, quantizeDepth, shotLimits } from './depth-math';
import { maxMotionVideoBytes, motionCapturePresets, resolveMotionCaptureConfig, type MotionCaptureConfig } from './types';

type Job = { video: Blob; config: MotionCaptureConfig; temporaryName: string };
type RecordInfo = { low: number; high: number; shot: number };
type ModelFile = { bytes: number; sha256: string };
type ModelManifest = { version: number; presets: Record<string, { width: number; height: number; frames: number; files: Record<string, ModelFile> }> };
const scope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<Job>) => void) | null;
  postMessage: (message: unknown) => void;
};
const report = (progress: number, stage: string) => scope.postMessage({ type: 'progress', progress, stage });
const modelRoot = '/models/video-depth-anything/v1';

async function loadModelBytes(path: string, expected: ModelFile, progress: (fraction: number) => void) {
  let cache: Cache | undefined;
  try { cache = await caches.open('vc-video-depth-v1'); } catch { /* Storage may be disabled; inference still works. */ }
  let response = await cache?.match(path);
  if (!response) {
    response = await fetch(path);
    if (!response.ok || !response.body) throw new Error('深度模型下载失败，请检查网络后重试。');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > expected.bytes) { await reader.cancel(); throw new Error('深度模型文件大小不匹配，请重新加载。'); }
      chunks.push(value);
      progress(received / expected.bytes);
    }
    const data = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
    response = new Response(data);
  }
  const data = new Uint8Array(await response.arrayBuffer());
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (data.byteLength !== expected.bytes || digest !== expected.sha256) {
    await cache?.delete(path);
    throw new Error('深度模型校验失败，请重新处理以下载完整模型。');
  }
  await cache?.put(path, new Response(data)).catch(() => {});
  progress(1);
  return data;
}

async function preserveAudio(input: Input, output: Output<Mp4OutputFormat, BufferTarget>, duration: number, start: number) {
  const track = await input.getPrimaryAudioTrack();
  if (!track) return async () => {};
  const codec = await track.getCodec();
  if (codec && output.format.getSupportedAudioCodecs().includes(codec)) {
    const source = new EncodedAudioPacketSource(codec);
    const decoderConfig = await track.getDecoderConfig();
    if (!decoderConfig) throw new Error('无法读取原视频音轨，请换用 MP4 视频。');
    output.addAudioTrack(source);
    return async () => {
      for await (const packet of new EncodedPacketSink(track).packets()) {
        if (packet.timestamp >= start + duration) break;
        if (packet.timestamp + packet.duration <= start) continue;
        await source.add(packet.clone({ timestamp: packet.timestamp - start }), { decoderConfig });
      }
      source.close();
    };
  }
  if (!await track.canDecode() || !await canEncodeAudio('aac')) {
    throw new Error('当前浏览器无法保留这段视频的音轨，请先将素材转为带 AAC 音频的 MP4。');
  }
  const source = new AudioSampleSource({ codec: 'aac', bitrate: 192_000 });
  output.addAudioTrack(source);
  return async () => {
    for await (const sample of new AudioSampleSink(track).samples(start, start + duration)) {
      try {
        sample.setTimestamp(sample.timestamp - start);
        await source.add(sample);
      } finally { sample.close(); }
    }
    source.close();
  };
}

async function processVideo(job: Job) {
  const config = resolveMotionCaptureConfig(job.config);
  const preset = motionCapturePresets[config.quality];
  const input = new Input({ source: new BlobSource(job.video), formats: ALL_FORMATS });
  let encoder: ort.InferenceSession | undefined;
  let head: ort.InferenceSession | undefined;
  let output: Output<Mp4OutputFormat, BufferTarget> | undefined;
  let spool: FileSystemWritableFileStream | undefined;
  let directory: FileSystemDirectoryHandle | undefined;
  let root: FileSystemDirectoryHandle | undefined;
  try {
    report(1, '正在检查视频与显卡');
    if (!('gpu' in navigator) || !('VideoEncoder' in globalThis) || !('VideoDecoder' in globalThis)) {
      throw new Error('当前浏览器不支持 GPU 视频处理，请使用支持 WebGPU 的新版 Chrome 或 Edge。');
    }
    const track = await input.getPrimaryVideoTrack();
    if (!track || !await track.canDecode()) throw new Error('当前浏览器无法解码这段视频，请转为 MP4 后重试。');
    const [width, height, duration, start, metrics] = await Promise.all([
      track.getDisplayWidth(), track.getDisplayHeight(), track.computeDuration(), track.getFirstTimestamp(), track.computeFrameRateMetrics({ targetPacketCount: 60 }),
    ]);
    const length = duration - start;
    if (!Number.isFinite(length) || length <= 0 || length > 60.05 || width <= 0 || height <= 0 || Math.max(width, height) > 8192) {
      throw new Error('请选择尺寸有效且不超过 60 秒的视频。');
    }
    const fps = Math.max(1, Math.min(preset.fps, metrics.bestGuessFrameRate || preset.fps));
    const frameCount = Math.ceil(length * fps - 1e-6);
    const rect = containRect(width, height, preset.width, preset.height);
    const outputScale = Math.min(1, preset.outputSize / Math.max(width, height));
    const outputWidth = Math.max(2, Math.floor(width * outputScale / 2) * 2);
    const outputHeight = Math.max(2, Math.floor(height * outputScale / 2) * 2);
    if (!await canEncodeVideo('avc', { width: outputWidth, height: outputHeight, bitrate: 4_000_000 })) {
      throw new Error('当前浏览器无法导出 MP4，请使用新版 Chrome 或 Edge。');
    }
    if (!navigator.storage?.getDirectory) throw new Error('当前浏览器不支持本地视频暂存，请使用普通模式的新版 Chrome 或 Edge。');
    const estimate = await navigator.storage.estimate();
    const needed = rect.width * rect.height * frameCount * 2 + 100 * 1024 * 1024;
    if (estimate.quota && estimate.usage !== undefined && estimate.quota - estimate.usage < needed) {
      throw new Error('浏览器可用存储空间不足，请降低精度或缩短视频后重试。');
    }
    root = await navigator.storage.getDirectory();
    directory = await root.getDirectoryHandle(job.temporaryName, { create: true });
    const fileHandle = await directory.getFileHandle('depth.bin', { create: true });
    spool = await fileHandle.createWritable();

    const manifestResponse = await fetch(`${modelRoot}/manifest.json`);
    if (!manifestResponse.ok) throw new Error('浏览器深度模型尚未准备完成，请联系维护者准备模型文件。');
    const manifest = await manifestResponse.json() as ModelManifest;
    const entry = manifest.presets[config.quality];
    if (manifest.version !== 1 || entry?.width !== preset.width || entry.height !== preset.height || entry.frames !== preset.frames) {
      throw new Error('深度模型版本不匹配，请刷新页面后重试。');
    }
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmPaths = `${location.origin}/motion-runtime/ort-1.31.1/`;
    ort.env.logLevel = 'error';
    for (const part of ['encoder', 'head'] as const) {
      const bytes = await loadModelBytes(`${modelRoot}/${config.quality}/${part}.onnx`, entry.files[part], (fraction) => {
        report(Math.round(2 + (part === 'encoder' ? 0 : 5) + fraction * 5), `正在准备${preset.label}精度模型 · ${part === 'encoder' ? '画面分析' : '动作分析'} ${Math.round(fraction * 100)}%`);
      });
      report(part === 'encoder' ? 7 : 12, '正在初始化 GPU，首次处理需要稍等');
      const session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
      if (part === 'encoder') encoder = session;
      else head = session;
    }
    if (!encoder || !head) throw new Error('无法初始化 GPU 深度模型。');

    const featureSize = preset.width / 14 * (preset.height / 14) * 384;
    const features = Array.from({ length: 4 }, () => new Float32Array(preset.frames * featureSize));
    const records: RecordInfo[] = [];
    const samples = new Map<number, number[]>();
    let shot = 0;
    let windowCount = 0;
    let previousDepths: Float32Array[] = [];
    let previousThumbnail: Uint8ClampedArray | undefined;
    const thumbnail = new OffscreenCanvas(64, 36);
    const thumbnailContext = thumbnail.getContext('2d', { willReadFrequently: true })!;
    const preprocess = new OffscreenCanvas(preset.width, preset.height);
    const context = preprocess.getContext('2d', { willReadFrequently: true })!;
    const pixels = new Float32Array(3 * preset.width * preset.height);
    const pixelCount = preset.width * preset.height;

    const write = async (depth: Float32Array) => {
      const { values, low, high } = quantizeDepth(depth);
      await spool!.write(values);
      records.push({ low, high, shot });
      let shotSamples = samples.get(shot);
      if (!shotSamples) { shotSamples = []; samples.set(shot, shotSamples); }
      const stride = Math.max(1, Math.floor(depth.length / 256));
      for (let index = 0; index < depth.length; index += stride) shotSamples.push(depth[index]);
    };

    const inferWindow = async (finish: boolean) => {
      if (windowCount <= previousDepths.length) {
        if (finish) { for (const depth of previousDepths) await write(depth); previousDepths = []; windowCount = 0; }
        return;
      }
      for (const feature of features) {
        const last = (windowCount - 1) * featureSize;
        for (let frame = windowCount; frame < preset.frames; frame++) feature.set(feature.subarray(last, last + featureSize), frame * featureSize);
      }
      const feeds: Record<string, ort.Tensor> = {};
      for (let index = 0; index < 4; index++) feeds[`feat${index + 1}`] = new ort.Tensor('float32', features[index], [preset.frames, featureSize / 384, 384]);
      let predictions: ort.InferenceSession.ReturnType | undefined;
      try {
        predictions = await head!.run(feeds);
        const tensor = predictions[head!.outputNames[0]];
        const data = await tensor.getData() as Float32Array;
        const current: Float32Array[] = [];
        for (let frame = 0; frame < windowCount; frame++) current.push(cropDepth(data.subarray(frame * pixelCount, (frame + 1) * pixelCount), preset.width, rect));
        if (previousDepths.length) alignDepthWindows(current, previousDepths);
        const keep = finish ? 0 : preset.overlap;
        for (let frame = 0; frame < windowCount - keep; frame++) await write(current[frame]);
        previousDepths = keep ? current.slice(-keep) : [];
        for (const feature of features) feature.copyWithin(0, (windowCount - keep) * featureSize, windowCount * featureSize);
        windowCount = keep;
      } finally {
        Object.values(feeds).forEach((tensor) => tensor.dispose());
        if (predictions) Object.values(predictions).forEach((tensor) => tensor.dispose());
      }
    };

    const sink = new CanvasSink(track, { width: rect.width, height: rect.height, fit: 'fill', poolSize: 2 });
    const timestamps = Array.from({ length: frameCount }, (_, index) => start + index / fps);
    let index = 0;
    for await (const frame of sink.canvasesAtTimestamps(timestamps)) {
      if (!frame) throw new Error('部分视频帧无法读取，请转为 MP4 后重试。');
      thumbnailContext.drawImage(frame.canvas, 0, 0, 64, 36);
      const currentThumbnail = thumbnailContext.getImageData(0, 0, 64, 36).data;
      if (previousThumbnail && isSceneCut(previousThumbnail, currentThumbnail)) {
        await inferWindow(true);
        shot++;
      }
      previousThumbnail = currentThumbnail;
      context.fillStyle = '#000'; context.fillRect(0, 0, preset.width, preset.height);
      context.drawImage(frame.canvas, rect.x, rect.y, rect.width, rect.height);
      const image = context.getImageData(0, 0, preset.width, preset.height).data;
      const means = [0.485, 0.456, 0.406], deviations = [0.229, 0.224, 0.225];
      for (let channel = 0; channel < 3; channel++) {
        const offset = channel * pixelCount;
        for (let p = 0; p < pixelCount; p++) pixels[offset + p] = (image[p * 4 + channel] / 255 - means[channel]) / deviations[channel];
      }
      const inputTensor = new ort.Tensor('float32', pixels, [1, 3, preset.height, preset.width]);
      let result: ort.InferenceSession.ReturnType | undefined;
      try {
        result = await encoder.run({ pixels: inputTensor });
        for (let feature = 0; feature < 4; feature++) {
          const value = await result[`feat${feature + 1}`].getData() as Float32Array;
          if (value.length !== featureSize) throw new Error('深度模型输出尺寸不匹配。');
          features[feature].set(value, windowCount * featureSize);
        }
      } finally {
        inputTensor.dispose();
        if (result) Object.values(result).forEach((tensor) => tensor.dispose());
      }
      windowCount++;
      index++;
      report(13 + Math.floor(index / frameCount * 65), `正在分析动作 · ${preset.label}精度 · ${index}/${frameCount} 帧`);
      if (windowCount === preset.frames) await inferWindow(false);
    }
    await inferWindow(true);
    await spool.close(); spool = undefined;
    if (records.length !== frameCount) throw new Error('视频深度帧数不完整，请重试。');
    await encoder.release(); encoder = undefined;
    await head.release(); head = undefined;
    features.length = 0;
    previousDepths = [];

    report(79, '正在统一深度灰阶并导出视频');
    const limits = new Map(Array.from(samples, ([id, values]) => [id, shotLimits(values)]));
    const file = await fileHandle.getFile();
    const depthCanvas = new OffscreenCanvas(rect.width, rect.height);
    const depthContext = depthCanvas.getContext('2d')!;
    const outputCanvas = new OffscreenCanvas(outputWidth, outputHeight);
    const outputContext = outputCanvas.getContext('2d')!;
    output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const videoSource = new CanvasSource(outputCanvas, { codec: 'avc', bitrate: config.quality === 'high' ? 6_000_000 : 3_000_000 });
    output.addVideoTrack(videoSource, { frameRate: fps });
    const copyAudio = await preserveAudio(input, output, length, start);
    await output.start();
    const bytesPerFrame = rect.width * rect.height * 2;
    for (let frame = 0; frame < records.length; frame++) {
      const values = new Uint16Array(await file.slice(frame * bytesPerFrame, (frame + 1) * bytesPerFrame).arrayBuffer());
      const pixels = grayPixels(values, records[frame], limits.get(records[frame].shot)!, config.contrast, config.invert);
      depthContext.putImageData(new ImageData(pixels, rect.width, rect.height), 0, 0);
      outputContext.drawImage(depthCanvas, 0, 0, outputWidth, outputHeight);
      await videoSource.add(frame / fps, Math.min(1 / fps, length - frame / fps));
      if (frame % 5 === 0) report(79 + Math.floor(frame / frameCount * 14), '正在导出深度视频');
    }
    videoSource.close();
    report(94, '正在保留原声');
    await copyAudio();
    await output.finalize();
    const buffer = output.target.buffer;
    if (!buffer || buffer.byteLength > maxMotionVideoBytes) throw new Error('导出视频为空或超过 200 MB，请降低精度后重试。');
    return { blob: new Blob([buffer], { type: 'video/mp4' }), durationSeconds: length, width: outputWidth, height: outputHeight };
  } finally {
    if (spool) await spool.abort().catch(() => {});
    if (output && output.state !== 'finalized' && output.state !== 'canceled') await output.cancel().catch(() => {});
    await encoder?.release().catch(() => {});
    await head?.release().catch(() => {});
    input.dispose();
    if (directory && root) await root.removeEntry(job.temporaryName, { recursive: true }).catch(() => {});
  }
}

scope.onmessage = (event) => {
  void processVideo(event.data).then((result) => scope.postMessage({ type: 'result', ...result })).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    console.error('[motion-capture] browser processing failed', detail);
    const gpuFailure = /memory|buffer|device|GPU|shader|float16|WebGPU|tensor|kernel|onnxruntime|session/i.test(detail);
    scope.postMessage({ type: 'error', error: gpuFailure ? '显卡无法完成当前精度的处理，请选择更低精度后重试，或使用支持 WebGPU 的新版 Chrome / Edge。' : detail,
      ...(process.env.NODE_ENV !== 'production' ? { detail } : {}) });
  });
};
