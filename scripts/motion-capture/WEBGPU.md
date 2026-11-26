# Browser video depth

The motion node runs Video Depth Anything Small inside a dedicated Web Worker
using ONNX Runtime Web's WebGPU backend. Video decoding, inference, and encoding
run in the browser; the server only checks model availability, reads allowlisted
source media, and stores the completed video. End users do not need Python.
The server-side Python processing route has been removed.

## Presets

| Preset | Neural network input | Temporal window | Maximum analysis/output FPS | Maximum output long edge |
| --- | --- | --- | --- | --- |
| low | 392 × 224 | 8 frames | 10 | 640 |
| medium (default) | 588 × 336 | 16 frames | 15 | 960 |
| high | 910 × 518 | 32 frames | 30 | 1280 |

All use fp16 weights with fp32 graph input/output. Lower presets reduce the actual
network shape and temporal context, not just the rendered canvas size. Neural
network inputs preserve aspect ratio through letterboxing, which is cropped out
before depth normalization. Portrait video is supported, with fewer effective
pixels inside the fixed landscape model canvas.

Video is sampled against its timestamps rather than playback speed. Each chosen
frame is processed even when inference is slower than playback. Overlapping
windows reuse encoder features, align disparity scale and blend predictions for
the *same* timestamps. Cuts start a fresh temporal context. A fixed per-shot scale
is computed before rendering to avoid frame-by-frame brightness pumping.

Depth maps are quantized to 16-bit with a per-frame scale and temporarily spooled
to browser-private disk storage. Only a bounded temporal window is kept in RAM.
Temporary files are removed on success, failure and cancellation. The main thread
terminates the worker immediately on cancellation and performs a second cleanup.
Only one GPU job can run at a time in a page.

MP4 encoding and audio muxing also run in the worker. Compatible audio is copied;
other decodable audio is converted to AAC when the browser supports it. Audio
failures are reported instead of silently creating a muted result. The completed
video is saved with the existing storage upload API for persistent canvas and
downstream video-node references. TOS inputs are fetched through an allowlisted
same-origin read endpoint; inference always runs in the browser.

## Prepare distributable assets (maintainer step)

These commands are for development/packaging, not end users:

1. Prepare the original Small checkpoint and source with `npm run setup:motion`.
2. Install export tools into that environment:
   `.motion-runtime/bin/python -m pip install onnx==1.19.1 onnxconverter-common==1.16.0`.
3. Run `npm run setup:motion:webgpu`.

The script verifies the high preset against the upstream SHA256 digests and
exports low/medium from the same Small checkpoint without retraining. It writes
all six graphs plus checksums to `public/models/video-depth-anything/v1/`.
Include that directory when shipping/deploying the application. The checksum
manifest is generated last. Each preset downloads about 59 MB of model graphs on
first use and is cached separately by the browser.

`predev` and `prebuild` copy the pinned ONNX Runtime support files from
`node_modules` into `public/motion-runtime/`. They need no Python. Keep these
runtime assets with the deployed application, including Asyncify and JSPI files
because the runtime chooses the appropriate variant for the browser.

Upstream high-preset export:
https://huggingface.co/runes/video-depth-anything-small-webgpu

Model and conversion attribution:
https://huggingface.co/TheoreticallyTim/theoreticallypose-vda
https://github.com/DepthAnything/Video-Depth-Anything

Video Depth Anything **Small** uses Apache-2.0. Its license is copied alongside
the distributed graphs. Base/Large checkpoints are not included.

## Validation

- `npm run typecheck`
- `npm run test:motion` (numeric depth, browser orchestration and cancellation)
- `npm run build` (or `npm run build -- --webpack` where Turbopack's CSS subprocess is restricted)
- Browser verification must check each preset's MP4 frame count, duration, audio
  track and cancellation using real WebGPU/WebCodecs. CPU ONNX checks alone do
  not establish browser compatibility or performance.

The manual browser harness is saved in `tests/motion-capture/browser-check.tsx`.
For a local-only check, temporarily copy it to
`src/app/motion-browser-check/page.tsx` and copy
`tests/motion-capture/fixtures/browser-input.mp4` to
`public/motion-browser-fixture.mp4`. Open `/motion-browser-check` in the running
dev server. It renders the actual node controls and tests export/cancellation
without uploading anything. Remove both temporary copies after checking.
