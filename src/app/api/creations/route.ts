import { randomUUID } from 'node:crypto';
import type { WorkflowNode } from '@/lib/workflow-types';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { creationGenerationFromRow, creationGenerationStatus, isRecord, parseWorkflowNode } from '@/lib/database-records';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问创作记录。' }, { status: 401 });

    const result = await getDatabasePool().query(
      `SELECT id, kind, status, created_at_ms, updated_at_ms, node
       FROM creation_generations WHERE owner_id = $1 ORDER BY created_at_ms DESC`,
      [user.id],
    );
    return Response.json({ records: result.rows.map(creationGenerationFromRow) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let user;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再保存创作记录。' }, { status: 401 });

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

  const id = randomUUID();
  const now = Date.now();
  const savedNode = { ...node, data: { ...node.data, creationRecordId: id, configOpen: false } };
  const kind = node.data.kind;
  const status = creationGenerationStatus(savedNode);

  try {
    const result = await getDatabasePool().query(
      `INSERT INTO creation_generations (id, owner_id, kind, status, created_at_ms, updated_at_ms, node)
       VALUES ($1, $2, $3, $4, $5, $5, $6::jsonb)
       RETURNING id, kind, status, created_at_ms, updated_at_ms, node`,
      [id, user.id, kind, status, now, JSON.stringify(savedNode)],
    );
    return Response.json({ record: creationGenerationFromRow(result.rows[0]) }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
