import { isTosStorageConfigured } from '@/lib/tos-storage';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const runtime = 'nodejs';

export async function GET() {
  const directory = path.join(process.cwd(), 'public/models/video-depth-anything/v1');
  const modelsReady = await (async () => {
    try {
      const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'));
      if (manifest.version !== 1) return false;
      const checks = await Promise.all(['low', 'medium', 'high'].flatMap((quality) => ['encoder', 'head'].map(async (part) => {
        const expected = manifest.presets?.[quality]?.files?.[part]?.bytes;
        const file = await stat(path.join(directory, quality, `${part}.onnx`));
        return file.isFile() && file.size === expected;
      })));
      return checks.every(Boolean);
    } catch { return false; }
  })();
  return Response.json({ ready: modelsReady, modelsReady, runtime: 'webgpu', storageReady: isTosStorageConfigured() });
}
