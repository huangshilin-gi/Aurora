import { getAgentGraph, planningContextMessage, routeAgentSkill, toLangChainMessages } from '@/lib/agent';
import { parseAgentMessages } from '@/features/agent/messages';
import { parsePlanningContext, type AgentPlanningContext } from '@/features/agent/plans';
import { agentResponseToolName, parseAgentResponse } from '@/features/agent/responses';
import { AgentResponseError, agentErrorMessage } from '@/features/agent/errors';
import { getPublicVideoProviderConfig } from '@/features/video-generation/config';
import { getVideoModelProfile } from '@/features/video-generation/models';
import { getPublicImageProviderConfig } from '@/features/image-generation/config';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { parseAgentGenerationSelection } from '@/features/agent/generation-settings';
import { requirePointsUser } from '@/lib/points';
import { loadAgentSkills, selectSkillVisualAnalysisAssets, type AgentSkill, type AgentSkillTool } from '@/features/agent/skill-registry';
import { analyzeWithDoubaoVision } from '@/lib/doubao-vision';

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

function removeSkillLabel(text: string, skill?: AgentSkill) {
  if (!skill) return text;
  const prefix = [`使用技能：${skill.name}`, `使用技能: ${skill.name}`]
    .find((candidate) => text.startsWith(candidate));
  return prefix ? text.slice(prefix.length).trimStart() : text;
}

function sendEvent(controller: ReadableStreamDefaultController<Uint8Array>, data: unknown) {
  controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
}

function eventResponse(events: unknown[]) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { headers: { 'Cache-Control': 'no-cache, no-transform', 'Content-Type': 'text/event-stream; charset=utf-8' } });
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
  let requiredNames = extractMentionedReferenceNames(messages.at(-1)!.content);
  if (requiredNames.some((name) => !([...context.images, ...(context.videos ?? []), ...(context.audios ?? [])]).some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
    return Response.json({ error: '有引用素材已失效，请通过 @ 重新选择当前画布中的素材。' }, { status: 400 });
  }

  let skill: AgentSkill | undefined;
  let selectedTools: AgentSkillTool[] = [];
  let visualAnalysisAssets: NonNullable<AgentPlanningContext['visualAssets']> = [];
  try {
    const skills = await loadAgentSkills();
    const currentText = messages.at(-1)!.content;
    const startsNewTask = /(?:重新|另|新做|新建|换一套|换个任务|新任务)/u.test(currentText);
    if (startsNewTask) context.pendingProposal = undefined;
    const pendingSkill = context.pendingProposal && skills.find((candidate) => candidate.id === context.pendingProposal?.skillId);
    if (pendingSkill && !startsNewTask) {
      skill = pendingSkill;
      if (!requiredNames.length && context.pendingProposal) {
        const availableImages = new Set(context.images.map((image) => image.referenceName.toLocaleLowerCase()));
        requiredNames = [...new Set(context.pendingProposal.items.flatMap((item) => item.plan.referenceNames)
          .filter((name) => availableImages.has(name.toLocaleLowerCase())))];
      }
    } else if (skills.length) {
      const routed = await routeAgentSkill(currentText, {
        imageNames: context.images.map((image) => image.referenceName),
        selectedImageNames: context.visualAssets?.filter((asset) => asset.selected).map((asset) => asset.referenceName),
        textNodes: context.textNodes?.map(({ title, content }) => ({ title, content: content.slice(0, 2000) })),
        previousPlan: context.previousPlan?.title,
      }, skills);
      skill = routed?.skill;
      selectedTools = routed?.tools ?? [];
    }
    if (skill?.requires.includes('product-image')) {
      const selectedNames = context.visualAssets?.filter((asset) => asset.selected).map((asset) => asset.referenceName) ?? [];
      const productNames = requiredNames.length ? requiredNames : selectedNames.length ? selectedNames
        : context.images.length === 1 ? [context.images[0].referenceName] : [];
      if (!productNames.length) {
        const message = context.images.length
          ? '当前画布有多张图片，请在需求中使用 @ 选择要展示的商品图。'
          : '电商图片需要商品参考图，请先上传或选择一张商品图片。';
        return eventResponse([{ type: 'skill', id: skill.id, name: skill.name }, { type: 'token', token: message }, { type: 'done' }]);
      }
      requiredNames = productNames;
    }
    visualAnalysisAssets = selectSkillVisualAnalysisAssets(skill, selectedTools, context, requiredNames);
  } catch (error) {
    console.error('[agent] 技能路由或素材分析失败', error instanceof Error ? error.message : '未知错误');
    return Response.json({ error: '技能判断或商品素材分析失败，请稍后重试。' }, { status: 502 });
  }

  let graph: Awaited<ReturnType<typeof getAgentGraph>>;
  try {
    graph = await getAgentGraph(context, models, videoModel, skill);
  } catch (error) {
    // 服务端日志只记录模型初始化错误，不回传潜在的密钥或供应商响应细节。
    console.error('[agent] 模型初始化失败', error instanceof Error ? error.message : '未知错误');
    return Response.json(
      { error: '模型尚未配置或配置无效，请检查项目根目录的 .env.local。' },
      { status: 503 },
    );
  }

  const abortController = new AbortController();
  const abort = () => abortController.abort();
  request.signal.addEventListener('abort', abort, { once: true });
  let active = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: unknown) => { if (active) sendEvent(controller, event); };
      try {
        if (skill) emit({ type: 'skill', id: skill.id, name: skill.name });
        if (visualAnalysisAssets.length) {
          try {
            context.visualAnalysis = await analyzeWithDoubaoVision(
              '请结合用户上下文，说明参考素材中可观察到的主体、外观、颜色、材质、结构和清晰文字。不要推测不可见的信息。',
              visualAnalysisAssets.map((asset) => ({ kind: 'image', name: asset.fileName, mimeType: asset.mimeType, url: asset.url, storageUrl: asset.storageUrl })),
              abortController.signal,
            );
          } catch (error) {
            console.error('[agent] 视觉素材分析失败', error instanceof Error ? error.message : '未知错误');
            emit({ type: 'error', error: error instanceof Error ? error.message : '视觉素材分析失败，请稍后重试。' });
            return;
          }
        }
        const input = { messages: [planningContextMessage(context, imageProvider.model, models, videoModel ? { model: videoModel, profile: getVideoModelProfile(videoModel) } : undefined), ...toLangChainMessages(messages)] };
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
        const result = isRecord(call) && call.name === agentResponseToolName ? parseAgentResponse(call.args, context, models, requiredNames, videoModel, skill) : null;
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
        if (result.kind === 'image_set_confirmation') {
          emit({ type: 'image_set_confirmation', proposalId: result.proposalId });
        } else {
          const responseText = removeSkillLabel(
            result.kind === 'image_workflow' || result.kind === 'video_workflow' || result.kind === 'image_set_proposal'
              ? result.plan.summary : result.message,
            skill,
          );
          emit({ type: 'token', token: responseText });
          if (result.kind === 'image_set_proposal') emit({ type: 'proposal', proposal: { ...result.plan, summary: responseText } });
          if ((result.kind === 'image_workflow' || result.kind === 'video_workflow')) emit({ type: 'workflow', plan: { ...result.plan, summary: responseText },
            ...(result.kind === 'video_workflow' ? { videoProvider: videoProvider.provider } : {}) });
        }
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
