import { getAgentGraph, organizeImageSearchCandidates, planningContextMessage, routeAgentSkill, toLangChainMessages } from '@/lib/agent';
import { parseAgentMessages } from '@/features/agent/messages';
import { parsePlanningContext, productReferenceSignature, type AgentPlanningContext } from '@/features/agent/plans';
import { agentResponseToolName, parseAgentResponse } from '@/features/agent/responses';
import { AgentResponseError, agentErrorMessage, isAgentProviderTimeout } from '@/features/agent/errors';
import { getPublicVideoProviderConfig } from '@/features/video-generation/config';
import { getVideoModelProfile } from '@/features/video-generation/models';
import { getPublicImageProviderConfig } from '@/features/image-generation/config';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { parseAgentGenerationSelection } from '@/features/agent/generation-settings';
import { requirePointsUser } from '@/lib/points';
import { loadAgentSkills, selectSkillReferenceImages, type AgentSkill, type AgentSkillTool } from '@/features/agent/skill-registry';
import { analyzeWithDoubaoVision, DoubaoVisionError, reviewImageSearchWithDoubaoVision } from '@/lib/doubao-vision';
import { searchImageWithDoubao } from '@/lib/doubao-search';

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
  const explicitNames = requiredNames;
  if (requiredNames.some((name) => !([...context.images, ...(context.videos ?? []), ...(context.audios ?? [])]).some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
    return Response.json({ error: '有引用素材已失效，请通过 @ 重新选择当前画布中的素材。' }, { status: 400 });
  }

  let skill: AgentSkill | undefined;
  let selectedTools: AgentSkillTool[] = [];
  let continuation: 'revision' | 'proposal' | undefined;
  let planningMessages = messages;
  let referenceAssets: NonNullable<AgentPlanningContext['visualAssets']> = [];
  try {
    const skills = await loadAgentSkills();
    const currentText = messages.at(-1)!.content;
    const pending = context.pendingProposal;
    const pendingSkill = pending && skills.find(({ id, executor }) => id === pending.skillId && executor === 'image-set-workflow');
    const targets = context.imageRevisionTargets ?? [];
    const selectedNames = context.visualAssets?.filter((asset) => asset.selected).map((asset) => asset.referenceName) ?? [];
    const currentReferences = explicitNames.length ? explicitNames : selectedNames;
    const profiles = context.previousProductProfiles ?? [];
    delete context.previousProductProfiles;
    const eligibleProfiles = profiles.filter(({ skillId, productInfo, productEvidence, productResearchStatus }) =>
      skills.some(({ id, reusableProductFields }) => id === skillId && reusableProductFields?.length)
      && (Boolean(productEvidence?.length) || Boolean(productResearchStatus)
        || productInfo.some(({ values }) => values.some((value) => value !== '未提供'))));
    const activeProfile = context.generation?.kind !== 'video' && !currentReferences.length && eligibleProfiles.length === 1
      ? eligibleProfiles[0] : undefined;
    const matchingProfiles = currentReferences.length
      ? profiles.filter(({ referenceNames }) => productReferenceSignature(referenceNames) === productReferenceSignature(currentReferences))
      : [];
    const reusableProfile = activeProfile ?? (matchingProfiles.length === 1 ? matchingProfiles[0] : undefined);
    const reusableSkill = reusableProfile && skills.find(({ id, reusableProductFields }) => id === reusableProfile.skillId && reusableProductFields?.length);
    const options = [...(pendingSkill ? ['proposal'] : []), ...(reusableSkill ? ['product'] : []), ...targets.map(({ id }) => `image:${id}`)];
    if (pendingSkill && pending && /^(?:确认(?:[，,\s]+按(?:这个|此)?方案开始生成)?|按(?:这个|此)?方案开始生成)[。！!\s]*$/u.test(currentText)) {
      return eventResponse([
        { type: 'skill', id: pendingSkill.id, name: pendingSkill.name, continuation: 'proposal' },
        { type: 'image_set_confirmation', proposalId: pending.id },
        { type: 'done' },
      ]);
    }
    const routed = await routeAgentSkill(currentText, {
      generationKind: context.generation?.kind,
      imageNames: context.images.map((image) => image.referenceName),
      selectedImageNames: selectedNames,
      textNodes: context.textNodes?.map(({ title, content }) => ({ title, content: content.slice(0, 2000) })),
      matchingProductProfiles: matchingProfiles.map(({ skillId, referenceNames, productInfo, globalStyle, productSources, productEvidence, productResearchStatus }) => ({
        skillId, referenceNames, productInfo, globalStyle,
        confirmedSources: productSources?.map(({ title, url }) => ({ title, url })) ?? [], confirmedSourceCount: productSources?.length ?? 0,
        archivedExcerptCount: productEvidence?.length ?? 0, productResearchStatus,
        excerpts: productEvidence?.map(({ title, excerpt }) => ({ title, excerpt })),
      })),
      activeProduct: reusableSkill && reusableProfile && {
        skillId: reusableProfile.skillId, referenceNames: reusableProfile.referenceNames, productInfo: reusableProfile.productInfo,
        globalStyle: reusableProfile.globalStyle,
        confirmedSources: reusableProfile.productSources?.map(({ title, url }) => ({ title, url })) ?? [],
        confirmedSourceCount: reusableProfile.productSources?.length ?? 0, archivedExcerptCount: reusableProfile.productEvidence?.length ?? 0,
        productResearchStatus: reusableProfile.productResearchStatus,
        excerpts: reusableProfile.productEvidence?.map(({ title, excerpt }) => ({ title, excerpt })),
      },
      ...(options.length ? {
        recentConversation: messages.slice(-5, -1).map(({ role, content }) => ({ role, content: content.slice(0, 600) })),
        pendingProposal: pendingSkill && pending ? { title: pending.title, items: pending.items.map(({ slot, plan }) => ({ slot, title: plan.title })) } : undefined,
        imageRevisionTargets: targets.map(({ id, label, referenceName, latest }) => ({ continuation: `image:${id}`, label, referenceName, latest })),
      } : {}),
    }, skills, request.signal, options);
    const revision = targets.find(({ id }) => routed?.continuation === `image:${id}`);
    if (routed?.continuation === 'clarify') {
      return eventResponse([{ type: 'token', token: '你想修改哪一张图？可以用 @ 引用生成图，或告诉我图位名称。' }, { type: 'done' }]);
    }

    if (revision) {
      continuation = 'revision';
      skill = skills.find(({ id }) => id === revision.skillId);
      context.pendingProposal = undefined;
      context.previousPlan = undefined;
      context.generation = undefined;
      context.imageRevisionTargets = [revision];
      context.revisionTargetId = revision.id;
      requiredNames = explicitNames.filter((name) => name.toLowerCase() !== revision.referenceName?.toLowerCase());
    } else if (pendingSkill && pending && routed?.continuation === 'proposal') {
      continuation = 'proposal';
      skill = pendingSkill;
      context.previousPlan = undefined;
      context.imageRevisionTargets = undefined;
      if (!requiredNames.length) {
        requiredNames = [...new Set(pending.items.flatMap(({ plan }) => plan.referenceNames))];
      }
      const reusableFields = pendingSkill.reusableProductFields ?? [];
      if (reusableFields.length && pending.productInfo) {
        const productInfo = Array.isArray(pending.productInfo) ? pending.productInfo : [
          { label: '商品名称', values: [pending.productInfo.product] },
          { label: '类目', values: [pending.productInfo.category] },
          { label: '卖点池', values: pending.productInfo.sellingPoints },
        ];
        context.productProfile = {
          skillId: pending.skillId,
          referenceNames: requiredNames,
          productInfo: productInfo.filter(({ label, values }) => reusableFields.includes(label)
            && values.some((value) => value !== '未提供')),
          globalStyle: pending.globalStyle,
          productSources: pending.productSources,
          productEvidence: pending.productEvidence,
        };
      }
    } else {
      context.pendingProposal = undefined;
      context.imageRevisionTargets = undefined;
      const reuseProduct = routed?.continuation === 'product' && reusableSkill && reusableProfile;
      skill = reuseProduct ? skills.find(({ id }) => id === reuseProduct.skillId) : routed?.skill;
      if (reuseProduct) requiredNames = reuseProduct.referenceNames;
      selectedTools = routed?.tools ?? [];
      if (options.length && skill) {
        context.previousPlan = undefined;
        planningMessages = messages.slice(-1);
      }
    }
    if (skill && process.env.NODE_ENV === 'development') console.info('[agent] 技能工具', skill.id, selectedTools);
    if (!continuation && skill?.requires.includes('product-image')) {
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
    const reusableProductFields = skill?.reusableProductFields ?? [];
    const reusableSkillId = skill?.id;
    if (reusableSkillId && reusableProductFields.length && continuation !== 'revision') {
      const existing = profiles.find(({ skillId, referenceNames }) => skillId === reusableSkillId
        && productReferenceSignature(referenceNames) === productReferenceSignature(requiredNames));
      const productInfo = existing?.productInfo.filter(({ label, values }) => reusableProductFields.includes(label)
        && values.some((value) => value !== '未提供'));
      if (existing && productInfo?.length) context.productProfile = { ...existing, productInfo };
    }
    referenceAssets = selectSkillReferenceImages(skill, selectedTools, context, requiredNames);
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    console.error('[agent] 技能路由失败', error instanceof Error ? error.name : '未知错误');
    return isAgentProviderTimeout(error)
      ? Response.json({ error: '技能判断超时，请重试。' }, { status: 504 })
      : Response.json({ error: '技能判断失败，请稍后重试。' }, { status: 502 });
  }

  const searchTool = skill?.tools.find(({ id }) => id === 'web-search' && selectedTools.includes(id));
  const visionTool = skill?.tools.find(({ id }) => id === 'visual-analysis'
    && (selectedTools.includes(id) || (searchTool && skill.webSearchFallback === id)));
  const searches = Boolean(searchTool && referenceAssets.length);
    if (searches) {
      context.productSearchResults = [];
      context.productSearchArchive = [];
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
  const abort = () => abortController.abort(request.signal.reason);
  request.signal.addEventListener('abort', abort, { once: true });
  if (request.signal.aborted) abort();
  let active = true;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: unknown) => { if (active) sendEvent(controller, event); };
      try {
        abortController.signal.throwIfAborted();
        if (skill) emit({ type: 'skill', id: skill.id, name: skill.name, stage: searches ? 'research' : referenceAssets.length ? 'vision' : 'planning', continuation });
        else if (continuation) emit({ type: 'progress', continuation });
        if (referenceAssets.length) {
          let visionStarted = !searches;
          const startVision = () => {
            if (visionStarted) return;
            visionStarted = true;
            emit({ type: 'progress', stage: 'vision', ...(context.productResearchStatus === 'unavailable' ? { researchFailed: true } : {}) });
          };
          try {
            const signal = abortController.signal;
            const assets = referenceAssets.map((asset) => ({ kind: 'image' as const, name: asset.fileName, mimeType: asset.mimeType, url: asset.url, storageUrl: asset.storageUrl }));
            const prompt = ['请说明参考素材中可观察到的主体、外观、颜色、结构和清晰文字。不要推测不可见的信息。', visionTool?.description].filter(Boolean).join('\n');
            let analysis: string | undefined;
            let needsVision = Boolean(visionTool);
            if (searchTool) {
              const searchRules = [searchTool.invocationTiming, searchTool.description, skill?.webSearchInstructions, visionTool?.invocationTiming].filter(Boolean).join('\n');
              try {
                const searchApiKey = process.env.DOUBAO_SEARCH_API_KEY?.trim();
                if (!searchApiKey) throw new Error('未配置 DOUBAO_SEARCH_API_KEY');
                const primary = referenceAssets.find(({ referenceName }) => referenceName.toLowerCase() === requiredNames[0]?.toLowerCase()) ?? referenceAssets[0];
                const results = await searchImageWithDoubao(primary.storageUrl ?? primary.url, searchApiKey, signal);
                if (process.env.NODE_ENV === 'development') console.info('[agent] Global 以图搜图', `@${primary.referenceName}`, '返回', results.length, '条');
                if (results.length) {
                  const organized = await organizeImageSearchCandidates(results, {
                    request: messages.at(-1)!.content,
                    textNodes: context.textNodes,
                  }, searchRules, signal);
                  if (process.env.NODE_ENV === 'development') console.info('[agent] 候选资料整理', {
                    confirmed: organized.confirmed.length, pending: organized.candidates.length, needsVision: organized.needsVision,
                  });
                  needsVision = organized.needsVision && Boolean(visionTool);
                  const confirmed = organized.confirmed.map(({ title, url, excerpt }) => ({ title, url, excerpt }));
                  context.productSearchResults = confirmed;
                  if (needsVision && organized.candidates.length) {
                    startVision();
                    const checked = await reviewImageSearchWithDoubaoVision(`${prompt}\n${searchRules}`, assets, organized.candidates, signal);
                    analysis = checked.analysis;
                    context.productSearchResults = [...confirmed, ...checked.candidates.map(({ title, url, excerpt }) => ({ title, url, excerpt }))];
                    if (process.env.NODE_ENV === 'development') console.info('[agent] 视觉核验新增同款来源', checked.candidates.length, '条');
                  }
                }
                if (!context.productSearchResults?.length) context.productResearchStatus = 'no-sources';
                context.productSearchArchive = context.productSearchResults ?? [];
              } catch (error) {
                signal.throwIfAborted();
                context.productResearchStatus = visionStarted ? 'verification-unavailable' : 'unavailable';
                context.productSearchArchive = context.productSearchResults ?? [];
                if (visionStarted) {
                  needsVision = false;
                  context.visualAnalysisFailed = true;
                }
                console.warn('[agent] 商品资料检索或核验未完成', error instanceof DoubaoVisionError ? error.message : error instanceof Error ? error.name : '未知错误');
              }
            }
            if (analysis) context.visualAnalysis = analysis;
            else if (needsVision) {
              startVision();
              context.visualAnalysis = await analyzeWithDoubaoVision(prompt, assets, signal);
            } else delete context.visualAnalysis;
            if (context.visualAnalysis && process.env.NODE_ENV === 'development') {
              const references = referenceAssets.map(({ referenceName }) => `@${referenceName}`).join(', ');
              console.info(`[agent] 豆包视觉分析（整理前） ${references}\n${context.visualAnalysis}`);
            }
          } catch (error) {
            abortController.signal.throwIfAborted();
            context.visualAnalysisFailed = true;
            console.warn('[agent] 视觉素材分析未完成，规划仅使用已有文字信息', error instanceof Error ? error.name : '未知错误');
          }
          emit({ type: 'progress', stage: 'planning', ...(context.visualAnalysisFailed ? { visionFailed: true } : {}),
            ...(!visionStarted && context.productResearchStatus === 'unavailable' ? { researchFailed: true } : {}) });
        }
        const input = { messages: [planningContextMessage(context, requiredNames, imageProvider.model, models, videoModel ? { model: videoModel, profile: getVideoModelProfile(videoModel) } : undefined), ...toLangChainMessages(planningMessages)] };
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
        abortController.signal.throwIfAborted();
        if (invalidCalls || calls.length !== 1 || finalText.trim() || (finishReason !== 'tool_calls' && finishReason !== 'stop')) {
          throw new AgentResponseError('invalid_response');
        }
        const call = calls[0];
        const result = isRecord(call) && call.name === agentResponseToolName ? parseAgentResponse(call.args, context, models, requiredNames, videoModel, skill, explicitNames) : null;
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
        } else if (result.kind === 'image_revision') {
          const summary = removeSkillLabel(result.plan.summary, skill);
          emit({ type: 'token', token: summary });
          emit({ type: 'workflow', plan: { ...result.plan, summary }, targetId: result.targetId });
        } else {
          const responseText = removeSkillLabel(
            result.kind === 'image_workflow' || result.kind === 'video_workflow' || result.kind === 'image_set_proposal'
              ? result.plan.summary : result.message,
            skill,
          );
          emit({ type: 'token', token: responseText });
          if (result.kind === 'image_set_proposal') {
            if (searches && process.env.NODE_ENV === 'development') {
              console.info('[agent] 套图方案采用商品资料', result.plan.productSources?.length ?? 0, '条');
            }
            emit({ type: 'proposal', proposal: { ...result.plan, summary: responseText } });
          }
          if ((result.kind === 'image_workflow' || result.kind === 'video_workflow')) emit({ type: 'workflow', plan: { ...result.plan, summary: responseText },
            ...(result.kind === 'video_workflow' ? { videoProvider: videoProvider.provider } : {}) });
        }
        emit({ type: 'done' });
      } catch (error) {
        if (!abortController.signal.aborted) {
          console.error('[agent] 对话或流程规划失败', error instanceof Error ? error.name : '未知错误');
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
    ...(!skill && !continuation ? { 'X-Agent-Stage': 'planning' } : {}),
    },
  });
}
