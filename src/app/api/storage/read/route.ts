import { downloadFromTos, isTosPublicObjectUrl, isTosStorageConfigured, TosStorageError } from '@/lib/tos-storage';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request) {
  if (!isTosStorageConfigured()) return Response.json({ error: 'TOS_ACCESS_KEY 或 TOS_SECRET_KEY 尚未配置。' }, { status: 503 });
  const url = new URL(request.url).searchParams.get('url');
  if (!url || !isTosPublicObjectUrl(url, 'image')) return Response.json({ error: '只允许读取 llm-image 目录中的 TOS 图片。' }, { status: 400 });
  try {
    const bytes = await downloadFromTos(url, 'image', 100 * 1024 * 1024);
    const path = new URL(url).pathname.toLowerCase();
    const contentType = path.endsWith('.jpg') || path.endsWith('.jpeg') ? 'image/jpeg'
      : path.endsWith('.webp') ? 'image/webp'
        : path.endsWith('.gif') ? 'image/gif' : 'image/png';
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': contentType, 'Cache-Control': 'private, max-age=60', 'X-Content-Type-Options': 'nosniff' },
    });
  } catch (error) {
    if (error instanceof TosStorageError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '无法读取火山 TOS 图片。' }, { status: 502 });
  }
}
