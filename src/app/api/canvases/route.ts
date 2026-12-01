import type { CanvasSummary } from '@/features/workspaces/types';
import type { AuthenticatedUser } from '@/lib/auth';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';
import { parseCanvas, summarizeCanvas } from '@/lib/database-records';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问画布。' }, { status: 401 });

    const result = await getDatabasePool().query<{ summary: CanvasSummary }>(
      'SELECT summary FROM canvases WHERE owner_id = $1 ORDER BY sort_order_ms DESC, updated_at_ms DESC',
      [user.id],
    );
    return Response.json({ canvases: result.rows.map((row) => row.summary) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function POST(request: Request) {
  let user: AuthenticatedUser | null;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再保存画布。' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
  }
  const canvas = parseCanvas(body, undefined, user.id);
  if (!canvas) return Response.json({ error: 'Canvas document is invalid.' }, { status: 400 });
  const summary = summarizeCanvas(canvas);

  try {
    await getDatabasePool().query(
      `INSERT INTO canvases (id, owner_id, title, created_at_ms, updated_at_ms, sort_order_ms, document, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
      [canvas.id, user.id, canvas.title, canvas.createdAt, canvas.updatedAt, summary.sortOrder ?? canvas.createdAt,
        JSON.stringify(canvas), JSON.stringify(summary)],
    );
    return Response.json({ canvas, summary }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
