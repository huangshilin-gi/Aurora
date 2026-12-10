import { randomUUID } from 'node:crypto';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse, getDatabasePool } from '@/lib/database';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaultPageSize = 15;
const maximumPageSize = 50;
const maximumPromptNameLength = 30;
const maximumPromptDescriptionLength = 80;
const maximumSearchLength = 80;
const maximumContentLength = 100_000;

function positiveInteger(value: string | null, fallback: number, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

function readPromptFields(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const fields = value as Record<string, unknown>;
  if (typeof fields.name !== 'string' || typeof fields.description !== 'string' || typeof fields.content !== 'string') return null;

  const name = fields.name.trim();
  const description = fields.description.trim();
  if (!name || name.length > maximumPromptNameLength || description.length > maximumPromptDescriptionLength
    || fields.content.length > maximumContentLength) return null;

  return { name, description, content: fields.content };
}

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser();
    if (!user) return Response.json({ error: '请先登录后再访问提示词。' }, { status: 401 });

    const url = new URL(request.url);
    const page = positiveInteger(url.searchParams.get('page'), 1);
    const pageSize = positiveInteger(url.searchParams.get('pageSize'), defaultPageSize, maximumPageSize);
    const search = (url.searchParams.get('search') ?? '').trim().slice(0, maximumSearchLength);
    const result = await getDatabasePool().query(
      `SELECT id::text AS id, name, description
       FROM prompt_library
       WHERE owner_id = $1 AND ($2 = '' OR name ILIKE '%' || $2 || '%')
       ORDER BY updated_at_ms DESC, created_at_ms DESC, id
       LIMIT $3 OFFSET $4`,
      [user.id, search, pageSize + 1, (page - 1) * pageSize],
    );
    return Response.json({
      prompts: result.rows.slice(0, pageSize),
      page,
      pageSize,
      hasMore: result.rows.length > pageSize,
    }, { headers: { 'Cache-Control': 'no-store' } });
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
  if (!user) return Response.json({ error: '请先登录后再保存提示词。' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请求内容不是有效的 JSON。' }, { status: 400 });
  }
  const prompt = readPromptFields(body);
  if (!prompt) return Response.json({ error: '请填写名称，且确保名称、描述和内容未超出长度限制。' }, { status: 400 });

  const id = randomUUID();
  const now = Date.now();
  try {
    await getDatabasePool().query(
      `INSERT INTO prompt_library (id, owner_id, name, description, content, created_at_ms, updated_at_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $6)`,
      [id, user.id, prompt.name, prompt.description, prompt.content, now],
    );
    return Response.json({ prompt: { id, ...prompt, createdAt: now, updatedAt: now } }, {
      status: 201,
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
