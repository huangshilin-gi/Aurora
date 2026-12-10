import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const promptIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const maximumNameLength = 30;
const maximumDescriptionLength = 80;
const maximumContentLength = 100_000;

function readPromptFields(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const fields = value as Record<string, unknown>;
  if (typeof fields.name !== 'string' || typeof fields.description !== 'string' || typeof fields.content !== 'string') return null;
  const name = fields.name.trim();
  const description = fields.description.trim();
  if (!name || name.length > maximumNameLength || description.length > maximumDescriptionLength
    || fields.content.length > maximumContentLength) return null;
  return { name, description, content: fields.content };
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问提示词。' }, { status: 401 });
    const { id } = await params;
    if (!promptIdPattern.test(id)) return Response.json({ error: '提示词不存在。' }, { status: 404 });

    const result = await getDatabasePool().query(
      `SELECT id::text AS id, name, description, content,
              created_at_ms AS "createdAt", updated_at_ms AS "updatedAt"
       FROM prompt_library WHERE id = $1 AND owner_id = $2`,
      [id, user.id],
    );
    if (!result.rowCount) return Response.json({ error: '提示词不存在。' }, { status: 404 });
    return Response.json({ prompt: result.rows[0] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再保存提示词。' }, { status: 401 });

  const { id } = await params;
  if (!promptIdPattern.test(id)) return Response.json({ error: '提示词不存在。' }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请求内容不是有效的 JSON。' }, { status: 400 });
  }
  const prompt = readPromptFields(body);
  if (!prompt) return Response.json({ error: '请填写名称，且确保名称、描述和内容未超出长度限制。' }, { status: 400 });

  try {
    const result = await getDatabasePool().query(
      `UPDATE prompt_library
       SET name = $3, description = $4, content = $5, updated_at_ms = $6
       WHERE id = $1 AND owner_id = $2
       RETURNING id::text AS id, name, description, content,
                 created_at_ms AS "createdAt", updated_at_ms AS "updatedAt"`,
      [id, user.id, prompt.name, prompt.description, prompt.content, Date.now()],
    );
    if (!result.rowCount) return Response.json({ error: '提示词不存在。' }, { status: 404 });
    return Response.json({ prompt: result.rows[0] }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = await getCurrentUser();
  } catch (error) {
    return databaseErrorResponse(error);
  }
  if (!user) return Response.json({ error: '请先登录后再删除提示词。' }, { status: 401 });

  const { id } = await params;
  if (!promptIdPattern.test(id)) return Response.json({ error: '提示词不存在。' }, { status: 404 });
  try {
    const result = await getDatabasePool().query(
      'DELETE FROM prompt_library WHERE id = $1 AND owner_id = $2 RETURNING id',
      [id, user.id],
    );
    if (!result.rowCount) return Response.json({ error: '提示词不存在。' }, { status: 404 });
    return Response.json({ deleted: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
