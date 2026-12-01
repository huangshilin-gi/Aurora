import type { AuthenticatedUser } from '@/lib/auth';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';

export const runtime = 'nodejs';
export const maxDuration = 120;

const maxAssetBytes = 250 * 1024 * 1024;
const assetIdPattern = /^canvas-asset:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function readLimitedBody(request: Request): Promise<Buffer | undefined> {
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxAssetBytes) {
      await reader.cancel();
      throw new RangeError('Asset exceeds the upload limit.');
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks, totalBytes);
}

export async function POST(request: Request) {
  let user: AuthenticatedUser | null;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再上传素材。' }, { status: 401 });

  const assetId = request.headers.get('x-asset-id') ?? '';
  if (!assetIdPattern.test(assetId)) return Response.json({ error: 'A valid X-Asset-Id header is required.' }, { status: 400 });

  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (declaredLength > maxAssetBytes) return Response.json({ error: 'Asset cannot exceed 250 MB.' }, { status: 413 });

  let content: Buffer | undefined;
  try {
    content = await readLimitedBody(request);
  } catch (error) {
    if (error instanceof RangeError) return Response.json({ error: 'Asset cannot exceed 250 MB.' }, { status: 413 });
    return Response.json({ error: 'Unable to read asset data.' }, { status: 400 });
  }
  if (!content?.byteLength) return Response.json({ error: 'Asset body is empty.' }, { status: 400 });

  const mimeType = (request.headers.get('content-type') ?? 'application/octet-stream').split(';', 1)[0].trim().toLowerCase();
  if (!mimeType.startsWith('image/') && !mimeType.startsWith('video/') && !mimeType.startsWith('audio/')
    && mimeType !== 'application/octet-stream') {
    return Response.json({ error: 'Asset content type is unsupported.' }, { status: 415 });
  }

  try {
    const result = await getDatabasePool().query(
      `INSERT INTO canvas_assets (asset_id, owner_id, mime_type, byte_length, content, created_at_ms)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (asset_id) DO UPDATE
       SET mime_type = EXCLUDED.mime_type, byte_length = EXCLUDED.byte_length,
           content = EXCLUDED.content, created_at_ms = EXCLUDED.created_at_ms
       WHERE canvas_assets.owner_id = EXCLUDED.owner_id
       RETURNING asset_id`,
      [assetId, user.id, mimeType || 'application/octet-stream', content.byteLength, content, Date.now()],
    );
    if (!result.rowCount) return Response.json({ error: 'Asset ID is already owned by another account.' }, { status: 409 });
    return Response.json({ assetId, byteLength: content.byteLength }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
