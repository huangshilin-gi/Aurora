import type { WorkflowNode } from '@/lib/workflow-types';
import type { PoolClient } from 'pg';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { creationGenerationStatus, isRecord, isUuid, parseWorkflowNode } from '@/lib/database-records';

export const runtime = 'nodejs';

type LegacyCreation = {
  id: string;
  kind: 'image' | 'video';
  createdAt: number;
  updatedAt: number;
  node: WorkflowNode;
};

function parseLegacyCreations(value: unknown): LegacyCreation[] | undefined {
  if (!isRecord(value) || !Array.isArray(value.records) || value.records.length > 50) return undefined;
  const records: LegacyCreation[] = [];

  for (const candidate of value.records) {
    if (!isRecord(candidate) || typeof candidate.id !== 'string' || !isUuid(candidate.id)
      || (candidate.kind !== 'image' && candidate.kind !== 'video')
      || !Number.isSafeInteger(candidate.createdAt) || !Number.isSafeInteger(candidate.updatedAt)) return undefined;

    const node = parseWorkflowNode(candidate.node);
    if (!node || (node.data.kind !== 'image' && node.data.kind !== 'video') || node.data.kind !== candidate.kind) return undefined;
    records.push({
      id: candidate.id,
      kind: candidate.kind,
      createdAt: candidate.createdAt as number,
      updatedAt: candidate.updatedAt as number,
      node,
    });
  }
  return records;
}

function storedNode(node: WorkflowNode, id: string): WorkflowNode {
  const { selected: _selected, dragging: _dragging, resizing: _resizing, measured: _measured, ...saved } = structuredClone(node);
  return { ...saved, data: { ...saved.data, creationRecordId: id, configOpen: false } };
}

export async function POST(request: Request) {
  let user;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再迁移创作记录。' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }
  const records = parseLegacyCreations(body);
  if (!records) return Response.json({ error: 'Legacy creation records are invalid.' }, { status: 400 });

  let client: PoolClient | undefined;
  let imported = 0;
  try {
    client = await getDatabasePool().connect();
    await client.query('BEGIN');
    for (const record of records) {
      const node = storedNode(record.node, record.id);
      const status = creationGenerationStatus(node);
      const result = await client.query(
        `INSERT INTO creation_generations (id, owner_id, kind, status, created_at_ms, updated_at_ms, node)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [record.id, user.id, record.kind, status, record.createdAt, record.updatedAt, JSON.stringify(node)],
      );
      imported += result.rowCount ?? 0;
    }
    await client.query('COMMIT');
    return Response.json({ imported }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return databaseErrorResponse(error);
  } finally {
    client?.release();
  }
}
