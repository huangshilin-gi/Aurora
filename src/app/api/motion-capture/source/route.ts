import { downloadFromTos, isTosPublicObjectUrl, TosStorageError } from '@/lib/tos-storage';
import { maxMotionVideoBytes } from '@/features/motion-capture/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

/** Same-origin video read for browser decoding; constrain it to our video bucket. */
export async function GET(request: Request) {
  const url = new URL(request.url).searchParams.get('url');
  if (!url || !isTosPublicObjectUrl(url, 'video')) return Response.json({ error: '只允许读取本项目的 TOS 视频素材。' }, { status: 400 });
  try {
    const bytes = await downloadFromTos(url, 'video', maxMotionVideoBytes, request.signal);
    return new Response(new Uint8Array(bytes), { headers: {
      'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length),
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    } });
  } catch (error) {
    if (error instanceof TosStorageError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '无法读取上游视频，请稍后重试。' }, { status: 502 });
  }
}
