import type { WorkflowNode } from '@/lib/workflow-types';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { creationGenerationFromRow, creationGenerationStatus, isRecord, isUuid, parseWorkflowNode } from '@/lib/database-records';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return Response.json({ error: 'Creation ID is invalid.' }, { status: 400 });

  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问创作记录。' }, { status: 401 });

    const result = await getDatabasePool().query(
      `SELECT id, kind, status, created_at_ms, updated_at_ms, node
       FROM creation_generations WHERE id = $1 AND owner_id = $2`,
      [id, user.id],
    );
    if (!result.rowCount) return Response.json({ error: 'Creation record not found.' }, { status: 404 });
    return Response.json({ record: creationGenerationFromRow(result.rows[0]) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function PUT(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return Response.json({ error: 'Creation ID is invalid.' }, { status: 400 });

  let user;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再更新创作记录。' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }
  const node = isRecord(body) ? parseWorkflowNode(body.node) : undefined;
  if (!node || (node.data.kind !== 'image' && node.data.kind !== 'video')) {
    return Response.json({ error: 'Creation node must be an image or video node.' }, { status: 400 });
  }

  const now = Date.now();
  const savedNode = { ...node, data: { ...node.data, creationRecordId: id, configOpen: false } };
  const kind = node.data.kind;
  const status = creationGenerationStatus(savedNode);

  try {
    const result = await getDatabasePool().query(
      `UPDATE creation_generations
       SET kind = $3, status = $4, updated_at_ms = $5, node = $6::jsonb
       WHERE id = $1 AND owner_id = $2
       RETURNING id, kind, status, created_at_ms, updated_at_ms, node`,
      [id, user.id, kind, status, now, JSON.stringify(savedNode)],
    );
    if (!result.rowCount) return Response.json({ error: 'Creation record not found.' }, { status: 404 });
    return Response.json({ record: creationGenerationFromRow(result.rows[0]) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!isUuid(id)) return Response.json({ error: 'Creation ID is invalid.' }, { status: 400 });

  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再删除创作记录。' }, { status: 401 });

    const result = await getDatabasePool().query(
      'DELETE FROM creation_generations WHERE id = $1 AND owner_id = $2 RETURNING id', [id, user.id],
    );
    if (!result.rowCount) return Response.json({ error: 'Creation record not found.' }, { status: 404 });
    return new Response(null, { status: 204 });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
