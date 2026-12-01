import { getCurrentUser } from '@/lib/auth';
import { isTosPublicObjectUrl } from '@/lib/tos-storage';
import { analyzeWithDoubaoVision, DoubaoVisionError } from '@/lib/doubao-vision';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';

export const runtime = 'nodejs';
export const maxDuration = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAssets(value: unknown): WorkflowMediaAsset[] | undefined {
  if (!Array.isArray(value) || value.length > 40) return undefined;
  const assets: WorkflowMediaAsset[] = [];
  for (const item of value) {
    if (!isRecord(item) || !['image', 'video', 'audio', 'file'].includes(String(item.kind))) return undefined;
    if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > 255
      || typeof item.mimeType !== 'string' || item.mimeType.length > 100
      || typeof item.url !== 'string' || item.url.length > 2048) return undefined;
    const kind = item.kind as WorkflowMediaAsset['kind'];
    if (!isTosPublicObjectUrl(item.storageUrl && typeof item.storageUrl === 'string' ? item.storageUrl : item.url, kind)) return undefined;
    assets.push({ name: item.name.trim(), mimeType: item.mimeType, kind, url: item.url,
      ...(typeof item.storageUrl === 'string' ? { storageUrl: item.storageUrl } : {}) });
  }
  return assets;
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: '请先登录后再使用视觉分析。' }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return Response.json({ error: '请求内容不是有效的 JSON。' }, { status: 400 }); }
  const prompt = isRecord(body) && typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const assets = isRecord(body) ? parseAssets(body.assets) : undefined;
  if (prompt.length > 12_000 || !assets || (!prompt && !assets.length)) {
    return Response.json({ error: '文字或素材格式无效，请重新提交。' }, { status: 400 });
  }
  try {
    const analysis = await analyzeWithDoubaoVision(prompt, assets, request.signal);
    return Response.json({ analysis }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof DoubaoVisionError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '视觉分析失败，请稍后重试。' }, { status: 502 });
  }
}
