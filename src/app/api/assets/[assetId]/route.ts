import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ assetId: string }> };
const assetIdPattern = /^canvas-asset:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(_request: Request, context: RouteContext) {
  const { assetId } = await context.params;
  if (!assetIdPattern.test(assetId)) return Response.json({ error: 'Asset ID is invalid.' }, { status: 400 });

  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问素材。' }, { status: 401 });

    const result = await getDatabasePool().query<{ mime_type: string; byte_length: string; content: Buffer }>(
      'SELECT mime_type, byte_length, content FROM canvas_assets WHERE asset_id = $1 AND owner_id = $2', [assetId, user.id],
    );
    if (!result.rowCount) return Response.json({ error: 'Asset not found.' }, { status: 404 });
    const asset = result.rows[0];
    return new Response(new Uint8Array(asset.content), {
      headers: {
        'Cache-Control': 'private, max-age=60',
        'Content-Length': asset.byte_length,
        'Content-Type': asset.mime_type,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { assetId } = await context.params;
  if (!assetIdPattern.test(assetId)) return Response.json({ error: 'Asset ID is invalid.' }, { status: 400 });

  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再删除素材。' }, { status: 401 });

    const result = await getDatabasePool().query(
      'DELETE FROM canvas_assets WHERE asset_id = $1 AND owner_id = $2 RETURNING asset_id', [assetId, user.id],
    );
    if (!result.rowCount) return Response.json({ error: 'Asset not found.' }, { status: 404 });
    return new Response(null, { status: 204 });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
