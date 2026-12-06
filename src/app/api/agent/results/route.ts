import { getAgentResultSummary } from '@/lib/agent';
import { resolveAgentChatModel } from '@/lib/agent-models';
import { requirePointsUser } from '@/lib/points';
import { loadAgentSkills } from '@/features/agent/skill-registry';
import { isAgentProviderTimeout } from '@/features/agent/errors';

export const runtime = 'nodejs';

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export async function POST(request: Request) {
  const user = await requirePointsUser();
  if (user instanceof Response) return user;
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body) || !Array.isArray(body.jobs) || body.jobs.length < 1 || body.jobs.length > 12) {
    return Response.json({ error: '生成结果格式无效。' }, { status: 400 });
  }
  const chatModel = resolveAgentChatModel(body.chatModel);
  if (body.chatModel !== undefined && !chatModel) {
    return Response.json({ error: '所选对话模型不可用，请刷新页面后重新选择。' }, { status: 400 });
  }
  const jobs = [];
  for (const job of body.jobs) {
    if (!isRecord(job) || typeof job.title !== 'string' || typeof job.direction !== 'string'
      || (job.kind !== 'image' && job.kind !== 'video') || !Array.isArray(job.outputs) || job.outputs.length > 10) {
      return Response.json({ error: '生成结果格式无效。' }, { status: 400 });
    }
    const title = job.title.slice(0, 150);
    const outputs = job.outputs.map((output) => ({
      title: isRecord(output) && typeof output.title === 'string' ? output.title.slice(0, 150) : title,
    }));
    jobs.push({ title, direction: job.direction.slice(0, 2000), kind: job.kind, outputs,
      ...(typeof job.error === 'string' ? { error: job.error.slice(0, 300) } : {}),
      ...(typeof job.expected === 'number' ? { expected: job.expected } : {}) });
  }
  try {
    const skill = typeof body.skillId === 'string' ? (await loadAgentSkills()).find(({ id }) => id === body.skillId) : undefined;
    const skillRules = skill?.body.match(/^## 生成结果总结\r?\n([\s\S]*?)(?=\r?\n## |$)/m)?.[1]?.trim();
    request.signal.throwIfAborted();
    const summary = await getAgentResultSummary({ jobs, revision: body.revision === true }, skillRules, request.signal, chatModel);
    return Response.json({ summary });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (isAgentProviderTimeout(error)) return Response.json({ error: '生成总结请求超时。' }, { status: 504 });
    return Response.json({ error: '暂时无法整理生成总结。' }, { status: 502 });
  }
}
