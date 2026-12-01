import type { CanvasDocument } from '@/features/workspaces/types';
import type { AuthenticatedUser } from '@/lib/auth';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { isUuid, parseCanvas, summarizeCanvas } from '@/lib/database-records';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return Response.json({ error: 'Canvas ID is invalid.' }, { status: 400 });

  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问画布。' }, { status: 401 });

    const result = await getDatabasePool().query<{ document: CanvasDocument }>(
      'SELECT document FROM canvases WHERE id = $1 AND owner_id = $2', [id, user.id],
    );
    if (!result.rowCount) return Response.json({ error: 'Canvas not found.' }, { status: 404 });
    return Response.json({ canvas: result.rows[0].document }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return Response.json({ error: 'Canvas ID is invalid.' }, { status: 400 });

  let user: AuthenticatedUser | null;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再更新画布。' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }
  const canvas = parseCanvas(body, id, user.id);
  if (!canvas) return Response.json({ error: 'Canvas document is invalid.' }, { status: 400 });

  try {
    const pool = getDatabasePool();
    const existing = await pool.query<{ sort_order_ms: string }>(
      'SELECT sort_order_ms FROM canvases WHERE id = $1 AND owner_id = $2', [id, user.id],
    );
    if (!existing.rowCount) return Response.json({ error: 'Canvas not found.' }, { status: 404 });

    const sortOrder = Number(existing.rows[0].sort_order_ms);
    const summary = summarizeCanvas(canvas, sortOrder);
    const result = await pool.query(
      `UPDATE canvases
       SET title = $3, updated_at_ms = $4, document = $5::jsonb, summary = $6::jsonb
       WHERE id = $1 AND owner_id = $2`,
      [id, user.id, canvas.title, canvas.updatedAt, JSON.stringify(canvas), JSON.stringify(summary)],
    );
    if (!result.rowCount) return Response.json({ error: 'Canvas not found.' }, { status: 404 });
    return Response.json({ canvas, summary }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return Response.json({ error: 'Canvas ID is invalid.' }, { status: 400 });

  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再删除画布。' }, { status: 401 });

    const result = await getDatabasePool().query(
      'DELETE FROM canvases WHERE id = $1 AND owner_id = $2 RETURNING id', [id, user.id],
    );
    if (!result.rowCount) return Response.json({ error: 'Canvas not found.' }, { status: 404 });
    return new Response(null, { status: 204 });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
