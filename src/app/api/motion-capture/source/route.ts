import { isTosPublicObjectUrl } from '@/lib/tos-storage';
import { maxMotionVideoBytes } from '@/features/motion-capture/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Same-origin video read for browser decoding; constrain it to our video bucket. */
export async function GET(request: Request) {
  const url = new URL(request.url).searchParams.get('url');
  if (!url || !isTosPublicObjectUrl(url, 'video')) return Response.json({ error: '只允许读取本项目的 TOS 视频素材。' }, { status: 400 });
  const range = request.headers.get('range');
  if (range && (!/^bytes=\d*-\d*$/u.test(range) || range === 'bytes=-')) {
    return Response.json({ error: '视频读取范围无效。' }, { status: 416 });
  }
  try {
    const upstream = await fetch(url, {
      cache: 'no-store',
      headers: range ? { range } : undefined,
      signal: request.signal,
    });
    if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
      return Response.json({ error: '无法读取上游视频，请确认素材已上传并公开可读。' }, { status: upstream.status });
    }
    const contentLength = Number(upstream.headers.get('content-length') ?? 0);
    if (contentLength > maxMotionVideoBytes) {
      await upstream.body?.cancel();
      return Response.json({ error: '视频素材超过浏览器处理上限。' }, { status: 413 });
    }
    const headers = new Headers({
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
    });
    for (const name of ['content-length', 'content-range', 'last-modified', 'etag']) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return Response.json({ error: '无法读取上游视频，请稍后重试。' }, { status: 502 });
  }
}
