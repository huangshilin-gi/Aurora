const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const runtime = path.join(root, 'node_modules/onnxruntime-web/dist');
const destination = path.join(root, 'public/motion-runtime/ort-1.31.1');
fs.mkdirSync(destination, { recursive: true });
for (const name of ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm',
  'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm',
  'ort-wasm-simd-threaded.jspi.mjs', 'ort-wasm-simd-threaded.jspi.wasm']) {
  fs.copyFileSync(path.join(runtime, name), path.join(destination, name));
}
