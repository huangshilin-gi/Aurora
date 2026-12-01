import { getAgentGraph, planningContextMessage, toLangChainMessages } from '@/lib/agent';
import { parseAgentMessages } from '@/features/agent/messages';
import { parsePlanningContext } from '@/features/agent/plans';
import { agentResponseToolName, parseAgentResponse } from '@/features/agent/responses';
import { AgentResponseError, agentErrorMessage } from '@/features/agent/errors';
import { getPublicVideoProviderConfig } from '@/features/video-generation/config';
import { getVideoModelProfile } from '@/features/video-generation/models';
import { getPublicImageProviderConfig } from '@/features/image-generation/config';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { parseAgentGenerationSelection } from '@/features/agent/generation-settings';
import { requirePointsUser } from '@/lib/points';

export const runtime = 'nodejs';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  return content.map((block) => {
    if (!isRecord(block)) return '';
    return typeof block.text === 'string' ? block.text : '';
  }).join('');
}

function sendEvent(controller: ReadableStreamDefaultController<Uint8Array>, data: unknown) {
  controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
}

export async function POST(request: Request) {
  const user = await requirePointsUser();
  if (user instanceof Response) return user;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: '请求内容不是有效的 JSON。' }, { status: 400 });
  }

  const messages = parseAgentMessages(body);
  if (!messages) {
    return Response.json({ error: '消息格式无效，请刷新页面后重试。' }, { status: 400 });
  }
  const imageProvider = getPublicImageProviderConfig();
  const models = imageProvider.models.map((model) => model.value);
  const videoProvider = getPublicVideoProviderConfig();
  const videoModel = videoProvider.supported && videoProvider.apiKeyConfigured ? videoProvider.model : '';
  const context = parsePlanningContext(isRecord(body) ? body.canvas : undefined, models, videoModel);
  if (!context) return Response.json({ error: '画布素材信息无效，请刷新后重试。' }, { status: 400 });
  if (isRecord(body) && body.generation !== undefined) {
    const generation = parseAgentGenerationSelection(body.generation, models, videoModel);
    if (!generation) return Response.json({ error: '所选模型或规格不可用，请重新选择生成参数。' }, { status: 400 });
    context.generation = generation;
  }
  const requiredNames = extractMentionedReferenceNames(messages.at(-1)!.content);
  if (requiredNames.some((name) => !([...context.images, ...(context.videos ?? []), ...(context.audios ?? [])]).some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
    return Response.json({ error: '有引用素材已失效，请通过 @ 重新选择当前画布中的素材。' }, { status: 400 });
  }

  let graph: Awaited<ReturnType<typeof getAgentGraph>>;
  try {
    graph = await getAgentGraph(context, models, videoModel);
  } catch (error) {
    // 服务端日志只记录模型初始化错误，不回传潜在的密钥或供应商响应细节。
    console.error('[agent] 模型初始化失败', error instanceof Error ? error.message : '未知错误');
    return Response.json(
      { error: '模型尚未配置或配置无效，请检查项目根目录的 .env.local。' },
      { status: 503 },
    );
  }

  const input = { messages: [planningContextMessage(context, imageProvider.model, models, videoModel ? { model: videoModel, profile: getVideoModelProfile(videoModel) } : undefined), ...toLangChainMessages(messages)] };
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  request.signal.addEventListener('abort', abort, { once: true });
  let active = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: unknown) => { if (active) sendEvent(controller, event); };
      try {
        // Never forward raw model tokens or partial JSON. The entire response must pass the schema first.
        const graphStream = await graph.stream(input, { streamMode: 'updates', signal: abortController.signal });
        let calls: unknown[] = [];
        let invalidCalls = false;
        let finalText = '';
        let finishReason: unknown;
        for await (const chunk of graphStream) {
          if (isRecord(chunk) && isRecord(chunk.assistant) && Array.isArray(chunk.assistant.messages)) {
            const response: unknown = chunk.assistant.messages.at(-1);
            if (isRecord(response)) {
              calls = Array.isArray(response.tool_calls) ? response.tool_calls : [];
              invalidCalls = Array.isArray(response.invalid_tool_calls) && response.invalid_tool_calls.length > 0;
              finalText = textFromContent(response.content);
              finishReason = isRecord(response.response_metadata) ? response.response_metadata.finish_reason : undefined;
            }
          }
        }
        if (invalidCalls || calls.length !== 1 || finalText.trim() || (finishReason !== 'tool_calls' && finishReason !== 'stop')) {
          throw new AgentResponseError('invalid_response');
        }
        const call = calls[0];
        const result = isRecord(call) && call.name === agentResponseToolName ? parseAgentResponse(call.args, context, models, requiredNames, videoModel) : null;
        if (!result) {
          if (process.env.NODE_ENV !== 'production') {
            console.error('[agent] 工单诊断：模型返回未通过本地校验\n' + JSON.stringify({
              toolName: isRecord(call) ? call.name : undefined,
              toolArgs: isRecord(call) ? call.args : call,
              generation: context.generation,
              requiredReferenceNames: requiredNames,
              availableReferences: [...context.images, ...(context.videos ?? []), ...(context.audios ?? [])]
                .map(({ referenceName }) => referenceName),
            }, null, 2));
          }
          throw new AgentResponseError('invalid_plan');
        }
        emit({ type: 'token', token: (result.kind === 'image_workflow' || result.kind === 'video_workflow') ? result.plan.summary : result.message });
        if ((result.kind === 'image_workflow' || result.kind === 'video_workflow')) emit({ type: 'workflow', plan: result.plan,
          ...(result.kind === 'video_workflow' ? { videoProvider: videoProvider.provider } : {}) });
        emit({ type: 'done' });
      } catch (error) {
        if (!abortController.signal.aborted) {
          console.error('[agent] 对话或流程规划失败', error instanceof Error ? error.message : '未知错误');
          emit({ type: 'error', error: agentErrorMessage(error) });
        }
      } finally {
        request.signal.removeEventListener('abort', abort);
        if (active) controller.close();
      }
    },
    cancel() { active = false; abortController.abort(); },
  });

  return new Response(stream, {
    headers: {
      'Cache-Control': 'no-cache, no-transform',
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    },
  });
}
