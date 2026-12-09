import { getAgentGraph, organizeImageSearchCandidates, planningContextMessage, routeAgentSkill, toLangChainMessages } from '@/lib/agent';
import { resolveAgentChatModel } from '@/lib/agent-models';
import { agentProductEvidenceRequest, agentProductReviewPrompt, agentReferenceAnalysisPrompt } from '@/features/agent/prompt';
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
import { getAgentToolDeclaration, loadAgentSkills, selectAgentToolReferenceAssets, type AgentSkill, type AgentSkillTool, type AgentSkillToolDeclaration } from '@/features/agent/skill-registry';
import { analyzeWithDoubaoVision, DoubaoVisionError, reviewImageSearchWithDoubaoVision } from '@/lib/doubao-vision';
import { searchImageWithDoubao, searchWebWithDoubao } from '@/lib/doubao-search';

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

function requestsCompleteImageSet(text: string) {
  const asksForSet = /(?:套图|一套.{0,8}(?:图|图片)|整套.{0,8}(?:图|图片)|全套.{0,8}(?:图|图片))/u.test(text);
  const rejectsSet = /(?:不|别|无须|无需|不用).{0,5}(?:套图|一套|整套|全套)/u.test(text);
  return asksForSet && !rejectsSet;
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
  const requestedChatModel = isRecord(body) ? body.chatModel : undefined;
  const chatModel = resolveAgentChatModel(requestedChatModel);
  if (requestedChatModel !== undefined && !chatModel) {
    return Response.json({ error: '所选对话模型不可用，请刷新页面后重新选择。' }, { status: 400 });
  }
  const imageProvider = getPublicImageProviderConfig();
  const models = imageProvider.models.map((model) => model.value);
  const videoProvider = getPublicVideoProviderConfig();
  const videoModel = videoProvider.supported && videoProvider.apiKeyConfigured ? videoProvider.model : '';
  const context = parsePlanningContext(isRecord(body) ? body.canvas : undefined, models, videoModel);
  if (!context) return Response.json({ error: '画布素材信息无效，请刷新后重试。' }, { status: 400 });
  if (isRecord(body) && body.generationReady !== undefined) {
    if (typeof body.generationReady !== 'boolean') return Response.json({ error: '生成设置状态无效，请刷新后重试。' }, { status: 400 });
    context.generationEnabled = body.generationReady;
  }
  if (isRecord(body) && body.generation !== undefined) {
    const generation = parseAgentGenerationSelection(body.generation, models, videoModel, imageProvider.model);
    if (!generation) return Response.json({ error: '所选模型或规格不可用，请重新选择生成参数。' }, { status: 400 });
    context.generation = generation;
  }
  let marketingVideoSettings: ReturnType<typeof parseAgentGenerationSelection> = null;
  if (isRecord(body) && body.marketingVideoSettings !== undefined) {
    marketingVideoSettings = parseAgentGenerationSelection(body.marketingVideoSettings, models, videoModel, imageProvider.model);
    if (!marketingVideoSettings || marketingVideoSettings.kind !== 'video') {
      return Response.json({ error: '营销视频参数无效，请重新选择生成设置。' }, { status: 400 });
    }
  }
  let requiredNames = extractMentionedReferenceNames(messages.at(-1)!.content);
  const explicitNames = requiredNames;
  if (requiredNames.some((name) => !([...context.images, ...(context.videos ?? []), ...(context.audios ?? [])]).some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
    return Response.json({ error: '有引用素材已失效，请通过 @ 重新选择当前画布中的素材。' }, { status: 400 });
  }

  let skill: AgentSkill | undefined;
  let supportingSkills: AgentSkill[] = [];
  let selectedTools: AgentSkillTool[] = [];
  let continuation: 'revision' | 'proposal' | undefined;
  let planningMessages = messages;
  let referenceAssets: NonNullable<AgentPlanningContext['visualAssets']> = [];
  let searchAssets: NonNullable<AgentPlanningContext['visualAssets']> = [];
  let searchTool: AgentSkillToolDeclaration | undefined;
  let visionTool: AgentSkillToolDeclaration | undefined;
  let searchInstructions: string | undefined;
  let textSearchQuery: string | undefined;
  let routeUnavailable = false;
  try {
    const skills = await loadAgentSkills().catch(() => {
      console.warn('[agent] 技能目录读取失败，继续通用路由');
      return [];
    });
    const currentText = messages.at(-1)!.content;
    const pending = context.pendingProposal;
    const pendingSkill = pending && skills.find(({ id, executor }) => id === pending.skillId && executor === 'image-set-workflow');
    const pendingMarketingVideo = context.pendingMarketingVideoProposal;
    const pendingMarketingVideoSkill = pendingMarketingVideo
      && skills.find(({ id, executor }) => id === pendingMarketingVideo.skillId && executor === 'marketing-video-workflow');
    const targets = context.imageRevisionTargets ?? [];
    const uploads = messages.at(-1)?.attachments ?? [];
    const uploadedNames = context.visualAssets?.filter(({ url, storageUrl }) => uploads.some((asset) =>
      (asset.kind === 'image' || asset.kind === 'video') && asset.url === (storageUrl ?? url)))
      .map(({ referenceName }) => referenceName) ?? [];
    const selectedNames = uploadedNames.length ? uploadedNames
      : context.visualAssets?.filter((asset) => asset.selected).map((asset) => asset.referenceName) ?? [];
    const currentReferences = explicitNames.length ? explicitNames : selectedNames;
    const imageNames = new Set(context.images.map(({ referenceName }) => referenceName.toLowerCase()));
    const hasOnlyImageReferences = (names: string[]) => names.length > 0 && names.every((name) => imageNames.has(name.toLowerCase()));
    const candidates = skills.filter(({ requires }) => !requires.includes('product-image') || hasOnlyImageReferences(currentReferences));
    const profiles = context.previousProductProfiles ?? [];
    delete context.previousProductProfiles;
    const eligibleProfiles = profiles.filter(({ skillId, productInfo, productEvidence, productResearchStatus }) =>
      skills.some(({ id, reusableProductFields }) => id === skillId && reusableProductFields?.length)
      && (Boolean(productEvidence?.length) || Boolean(productResearchStatus)
        || productInfo.some(({ values }) => values.some((value) => value !== '未提供'))));
    const recentReferences = messages.slice(0, -1).reverse().filter(({ role }) => role === 'user')
      .map(({ content }) => extractMentionedReferenceNames(content)).find((names) => names.length);
    const activeProfile = !currentReferences.length ? recentReferences
      ? eligibleProfiles.find(({ referenceNames }) => productReferenceSignature(referenceNames) === productReferenceSignature(recentReferences))
      : eligibleProfiles.length === 1 ? eligibleProfiles[0] : undefined : undefined;
    const matchingProfiles = currentReferences.length
      ? profiles.flatMap((profile) => {
        const exact = productReferenceSignature(profile.referenceNames) === productReferenceSignature(currentReferences);
        if (exact) return [profile];
        const containsReferences = currentReferences.every((name) => profile.referenceNames.some((referenceName) => referenceName.toLowerCase() === name.toLowerCase()));
        if (!containsReferences || !profile.productInfo.some(({ referenceNames }) => referenceNames?.length)) return [];
        const matches = (names?: string[]) => !names?.length || names.some((name) => currentReferences.some((selected) => selected.toLowerCase() === name.toLowerCase()));
        return [{ ...profile, referenceNames: currentReferences,
          productInfo: profile.productInfo.filter(({ referenceNames }) => matches(referenceNames)),
          productSources: profile.productSources?.filter(({ referenceNames }) => matches(referenceNames)),
          productEvidence: profile.productEvidence?.filter(({ referenceNames }) => matches(referenceNames)),
        }];
      })
      : [];
    const reusableProfile = activeProfile ?? (matchingProfiles.length === 1 ? matchingProfiles[0] : undefined);
    const reusableSkill = reusableProfile && skills.find(({ id, reusableProductFields }) => id === reusableProfile.skillId && reusableProductFields?.length);
    const options = [...(pendingSkill || pendingMarketingVideoSkill ? ['proposal'] : []), ...(reusableSkill ? ['product'] : []), ...targets.map(({ id }) => `image:${id}`)];
    if (pendingSkill && pending && !uploads.length && /^(?:确认(?:[，,\s]+按(?:这个|此)?方案开始生成)?|同意|可以|就这样|开始生成|按(?:这个|此)?方案(?:开始生成|执行))[。！!\s]*$/u.test(currentText)) {
      return eventResponse([
        { type: 'skill', id: pendingSkill.id, name: pendingSkill.name, continuation: 'proposal' },
        { type: 'image_set_confirmation', proposalId: pending.id },
        { type: 'done' },
      ]);
    }
    if (pendingMarketingVideoSkill && pendingMarketingVideo && !uploads.length
      && /^(?:确认(?:[，,\s]+按(?:这个|此)?方案开始生成)?|同意|可以|就这样|开始生成|按(?:这个|此)?方案(?:开始生成|执行))[。！!\s]*$/u.test(currentText)) {
      return eventResponse([
        { type: 'skill', id: pendingMarketingVideoSkill.id, name: pendingMarketingVideoSkill.name, continuation: 'proposal' },
        { type: 'marketing_video_confirmation', proposalId: pendingMarketingVideo.id },
        { type: 'done' },
      ]);
    }
    const routed = await routeAgentSkill(currentText, {
      generationKind: context.generation?.kind,
      imageNames: context.images.map((image) => image.referenceName),
      videoNames: (context.videos ?? []).map((video) => video.referenceName),
      selectedImageNames: selectedNames.filter((name) => imageNames.has(name.toLocaleLowerCase())),
      selectedVideoNames: selectedNames.filter((name) => (context.videos ?? []).some((video) => video.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase())),
      currentImageReferences: currentReferences.filter((name) => imageNames.has(name.toLowerCase())),
      currentVideoReferences: currentReferences.filter((name) => (context.videos ?? []).some((video) => video.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase())),
      textNodes: context.textNodes?.map(({ title, content }) => ({ title, content: content.slice(0, 2000) })),
      matchingProductProfiles: matchingProfiles.map(({ skillId, referenceNames, productInfo, globalStyle, productSources, productEvidence, productResearchStatus }) => ({
        skillId, referenceNames, productInfo, globalStyle, productResearchStatus,
        confirmedSources: productSources?.map(({ title, url }) => ({ title, url })) ?? [],
        confirmedSourceCount: productSources?.length ?? 0, archivedExcerptCount: productEvidence?.length ?? 0,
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
      recentConversation: messages.slice(-5, -1).map(({ role, content }) => ({ role, content: content.slice(0, 600) })),
      ...(options.length ? {
        pendingProposal: pendingSkill && pending ? { title: pending.title, items: pending.items.map(({ slot, plan }) => ({ slot, title: plan.title })) } : undefined,
        pendingMarketingVideoProposal: pendingMarketingVideoSkill && pendingMarketingVideo ? {
          title: pendingMarketingVideo.title,
          objective: pendingMarketingVideo.objective,
          format: pendingMarketingVideo.format,
          shots: pendingMarketingVideo.shots.map(({ durationSeconds, visual }) => ({ durationSeconds, visual })),
        } : undefined,
        imageRevisionTargets: targets.map(({ id, label, referenceName, skillId, latest }) => ({ continuation: `image:${id}`, label, referenceName, skillId, latest })),
      } : {}),
    }, candidates, request.signal, options, chatModel);
    selectedTools = routed?.tools ?? [];
    supportingSkills = routed?.supportingSkills ?? [];
    const revision = targets.find(({ id }) => routed?.continuation === `image:${id}`);
    if (routed?.continuation === 'clarify') {
      return eventResponse([{ type: 'token', token: '你想修改哪一张图？可以用 @ 引用生成图，或告诉我图位名称。' }, { type: 'done' }]);
    }

    if (revision) {
      supportingSkills = [];
      continuation = 'revision';
      skill = skills.find(({ id }) => id === revision.skillId);
      context.pendingProposal = undefined;
      context.previousPlan = undefined;
      context.generation = undefined;
      context.imageRevisionTargets = [revision];
      context.revisionTargetId = revision.id;
      requiredNames = explicitNames.filter((name) => name.toLowerCase() !== revision.referenceName?.toLowerCase());
    } else if (pendingSkill && pending && routed?.continuation === 'proposal' && !uploadedNames.length) {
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
    } else if (pendingMarketingVideoSkill && pendingMarketingVideo && routed?.continuation === 'proposal' && !uploadedNames.length) {
      continuation = 'proposal';
      skill = pendingMarketingVideoSkill;
      context.previousPlan = undefined;
      context.imageRevisionTargets = undefined;
      context.pendingProposal = undefined;
      if (!requiredNames.length) requiredNames = pendingMarketingVideo.videoPlan.referenceNames;
    } else {
      context.pendingProposal = undefined;
      context.pendingMarketingVideoProposal = undefined;
      context.imageRevisionTargets = undefined;
      const reuseProduct = routed?.continuation === 'product' && reusableSkill && reusableProfile;
      skill = reuseProduct ? skills.find(({ id }) => id === reuseProduct.skillId) : routed?.skill;
      if (skill?.requires.includes('product-image')) {
        const productNames = reuseProduct ? reuseProduct.referenceNames : currentReferences;
        if (hasOnlyImageReferences(productNames)) requiredNames = productNames;
        else skill = undefined;
      }
      if (reuseProduct && skill) requiredNames = reuseProduct.referenceNames;
      if (options.length && skill && !reuseProduct) {
        context.previousPlan = undefined;
        planningMessages = messages.slice(-1);
      }
    }
    if (skill?.executor === 'marketing-video-workflow') {
      const profile = getVideoModelProfile(videoModel);
      context.generation = marketingVideoSettings ?? (context.generation?.kind === 'video' ? context.generation : {
        kind: 'video', model: videoModel, aspectRatio: profile.defaultAspectRatio, resolution: profile.defaultResolution,
      });
      context.generationEnabled = Boolean(videoModel);
    }
    if (skill?.executor !== 'image-set-workflow') supportingSkills = [];
    if (skill && process.env.NODE_ENV === 'development') console.info('[agent] 技能工具', skill.id, selectedTools);
    if (selectedTools.includes('motion-capture')) context.forceVideoDepth = true;
    if (skill?.executor === 'image-set-workflow' && requestsCompleteImageSet(currentText)) {
      context.requiresImageSetConfirmation = true;
    }
    if (!requiredNames.length && uploadedNames.length && (skill?.executor === 'image-workflow' || skill?.executor === 'image-set-workflow')) {
      requiredNames = uploadedNames;
    }
    const researchSkill = skills.find(({ reusableProductFields, tools }) => reusableProductFields?.length && tools.some(({ id }) => id === 'web-search'));
    const archiveSkill = skill?.executor === 'image-set-workflow' ? (skill.reusableProductFields?.length ? skill : undefined) : researchSkill;
    const toolReferenceNames = continuation === 'revision' ? explicitNames : requiredNames.length ? requiredNames : currentReferences;
    const toolAssets = continuation === 'revision' && !toolReferenceNames.length
      ? [] : selectAgentToolReferenceAssets(selectedTools, context, toolReferenceNames);
    searchAssets = toolAssets.filter(({ kind }) => kind === 'image');
    const toolSkill = skill ?? researchSkill;
    if (selectedTools.includes('web-search')) {
      if (routed?.searchQuery && (!skill?.requires.includes('product-image') || !searchAssets.length)) textSearchQuery = routed.searchQuery;
      else if (searchAssets.length) searchTool = getAgentToolDeclaration(toolSkill, 'web-search');
    }
    visionTool = toolAssets.length && (selectedTools.includes('visual-analysis') || (searchTool && toolSkill?.webSearchFallback === 'visual-analysis'))
      ? getAgentToolDeclaration(toolSkill, 'visual-analysis') : undefined;
    referenceAssets = selectedTools.includes('visual-analysis') ? toolAssets : searchTool || visionTool ? searchAssets : [];
    if (referenceAssets.length && !requiredNames.length && continuation !== 'revision') requiredNames = currentReferences;
    searchInstructions = toolSkill?.webSearchInstructions;
    if (archiveSkill && continuation !== 'revision') {
      const lookupNames = requiredNames.length ? requiredNames : currentReferences;
      const existingProfiles = matchingProfiles.filter(({ skillId }) => skillId === archiveSkill.id);
      if (existingProfiles.length) {
        context.productProfile = {
          skillId: archiveSkill.id, referenceNames: lookupNames,
          productInfo: existingProfiles.flatMap(({ productInfo }) => productInfo).slice(0, 20),
          globalStyle: existingProfiles.find(({ globalStyle }) => globalStyle)?.globalStyle,
          productSources: existingProfiles.flatMap(({ productSources }) => productSources ?? []),
          productEvidence: existingProfiles.flatMap(({ productEvidence }) => productEvidence ?? []).slice(0, 12),
          productResearchStatus: existingProfiles.find(({ productResearchStatus }) => productResearchStatus)?.productResearchStatus,
        };
      }
      if (referenceAssets.length && requiredNames.length <= 16 && hasOnlyImageReferences(requiredNames)) {
        context.productResearchTarget = { skillId: archiveSkill.id, referenceNames: requiredNames };
      }
    }
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    routeUnavailable = true;
    skill = undefined;
    supportingSkills = [];
    selectedTools = [];
    console.warn('[agent] 技能路由不可用，改用通用规划', isAgentProviderTimeout(error) ? 'TimeoutError' : error instanceof Error ? error.name : '未知错误');
  }

  const searches = Boolean(searchTool || textSearchQuery);
  const searchApiKey = searches ? process.env.DOUBAO_SEARCH_API_KEY?.trim() : undefined;
  if (searchTool) {
    context.productSearchResults = [];
    context.productSearchArchive = [];
  }

  let graph: Awaited<ReturnType<typeof getAgentGraph>>;
  try {
    graph = await getAgentGraph(context, models, videoModel, skill, supportingSkills, chatModel);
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
        if (skill) emit({ type: 'skill', id: skill.id, name: skill.name,
          supportingSkills: supportingSkills.map(({ id, name }) => ({ id, name })),
          stage: searches ? 'research' : referenceAssets.length ? 'vision' : 'planning', continuation });
        else if (continuation || searches || referenceAssets.length || routeUnavailable) emit({ type: 'progress', continuation, stage: searches ? 'research' : referenceAssets.length ? 'vision' : undefined });
        if (textSearchQuery) {
          try {
            if (!searchApiKey) throw new Error('未配置 DOUBAO_SEARCH_API_KEY');
            context.webSearchResults = await searchWebWithDoubao(textSearchQuery, searchApiKey, abortController.signal);
            if (!context.webSearchResults.length) context.webSearchStatus = 'no-results';
          } catch (error) {
            abortController.signal.throwIfAborted();
            console.warn('[agent] 网页搜索未完成，继续规划', error instanceof Error ? error.name : '未知错误');
            context.webSearchStatus = 'unavailable';
          }
        }
        if (referenceAssets.length) {
          let visionStarted = !searches;
          const startVision = () => {
            if (visionStarted) return;
            visionStarted = true;
            emit({ type: 'progress', stage: 'vision', ...(context.productResearchStatus === 'unavailable' ? { researchFailed: true } : {}) });
          };
          try {
            const signal = abortController.signal;
            const assets = referenceAssets.map((asset) => ({ kind: asset.kind, name: asset.referenceName, mimeType: asset.mimeType, url: asset.url, storageUrl: asset.storageUrl }));
            const prompt = agentReferenceAnalysisPrompt(visionTool?.description, referenceAssets.some(({ kind }) => kind === 'video'));
            const analyses: string[] = [];
            const reviewedReferences = new Set<string>();
            let needsVision = Boolean(visionTool && (!searchTool || selectedTools.includes('visual-analysis')));
            let researchFailed = false;
            if (searchTool) {
              const searchRules = [searchTool.invocationTiming, searchTool.description, searchInstructions, visionTool?.invocationTiming].filter(Boolean).join('\n');
              const confirmedResults: NonNullable<AgentPlanningContext['productSearchResults']> = [];
              for (const target of searchAssets) {
                try {
                  if (!searchApiKey) throw new Error('未配置 DOUBAO_SEARCH_API_KEY');
                  const results = await searchImageWithDoubao(target.storageUrl ?? target.url, searchApiKey, signal);
                  if (process.env.NODE_ENV === 'development') console.info('[agent] Global 以图搜图', `@${target.referenceName}`, '返回', results.length, '条');
                  if (!results.length) {
                    if (visionTool) needsVision = true;
                    continue;
                  }
                  const organized = await organizeImageSearchCandidates(results, {
                    request: agentProductEvidenceRequest(messages.at(-1)!.content, target.referenceName),
                    textNodes: context.textNodes,
                  }, searchRules, signal, chatModel);
                  if (process.env.NODE_ENV === 'development') console.info('[agent] 候选资料整理', {
                    referenceName: target.referenceName, confirmed: organized.confirmed.length,
                    pending: organized.candidates.length, needsVision: organized.needsVision,
                  });
                  const scoped = ({ title, url, excerpt }: { title: string; url: string; excerpt: string }) => ({
                    title, url, excerpt, referenceNames: [target.referenceName],
                  });
                  confirmedResults.push(...organized.confirmed.map(scoped));
                  if (organized.needsVision && visionTool && organized.candidates.length) {
                    startVision();
                    const targetAsset = { kind: 'image' as const, name: target.referenceName, mimeType: target.mimeType, url: target.url, storageUrl: target.storageUrl };
                    const checked = await reviewImageSearchWithDoubaoVision(agentProductReviewPrompt(prompt, target.referenceName, searchRules),
                      [targetAsset], organized.candidates, signal);
                    analyses.push(`@${target.referenceName}：${checked.analysis}`);
                    reviewedReferences.add(target.referenceName);
                    confirmedResults.push(...checked.candidates.map(scoped));
                    if (process.env.NODE_ENV === 'development') console.info('[agent] 视觉核验新增同款来源', `@${target.referenceName}`, checked.candidates.length);
                  } else if (organized.needsVision && visionTool) {
                    needsVision = true;
                  }
                } catch (error) {
                  signal.throwIfAborted();
                  researchFailed = true;
                  if (visionStarted) {
                    needsVision = false;
                    context.visualAnalysisFailed = true;
                  } else if (visionTool) {
                    needsVision = true;
                  }
                  console.warn('[agent] 商品资料检索或核验未完成', `@${target.referenceName}`, error instanceof DoubaoVisionError ? error.message : error instanceof Error ? error.name : '未知错误');
                }
              }
              context.productSearchResults = confirmedResults;
              context.productSearchArchive = confirmedResults;
              if (!confirmedResults.length) context.productResearchStatus = researchFailed ? 'unavailable' : 'no-sources';
              else if (researchFailed) context.productResearchStatus = 'verification-unavailable';
            }
            const remainingAssets = assets.filter(({ name }) => !reviewedReferences.has(name));
            if (needsVision && remainingAssets.length) {
              startVision();
              const visualAnalysis = await analyzeWithDoubaoVision(prompt, remainingAssets, signal);
              context.visualAnalysis = [...analyses, visualAnalysis].join('\n');
            } else if (analyses.length) context.visualAnalysis = analyses.join('\n');
            else delete context.visualAnalysis;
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
            ...(context.webSearchStatus === 'unavailable' || (!visionStarted && context.productResearchStatus === 'unavailable') ? { researchFailed: true } : {}) });
        } else if (textSearchQuery) {
          emit({ type: 'progress', stage: 'planning', ...(context.webSearchStatus === 'unavailable' ? { researchFailed: true } : {}) });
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
          if (process.env.NODE_ENV !== 'production' && process.env.NEXT_RUNTIME) {
            console.warn('[agent] 结构化回复未完成', {
              invalidToolCalls: invalidCalls,
              toolCallCount: calls.length,
              hasTextOutput: Boolean(finalText.trim()),
              finishReason: typeof finishReason === 'string' ? finishReason : undefined,
            });
          }
          throw new AgentResponseError('invalid_response');
        }
        const call = calls[0];
        const result = isRecord(call) && call.name === agentResponseToolName ? parseAgentResponse(call.args, context, models, requiredNames, videoModel, skill, explicitNames, {
          preferredImageModel: imageProvider.model,
          imageModels: imageProvider.models,
          userPrompt: messages.at(-1)!.content,
        }) : null;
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
        } else if (result.kind === 'marketing_video_confirmation') {
          emit({ type: 'marketing_video_confirmation', proposalId: result.proposalId });
        } else if (result.kind === 'product_research_reply') {
          emit({ type: 'token', token: result.message });
          emit({ type: 'product_profile', profile: result.profile });
        } else if (result.kind === 'image_revision') {
          const summary = removeSkillLabel(result.plan.summary, skill);
          emit({ type: 'token', token: summary });
          emit({ type: 'workflow', plan: { ...result.plan, summary }, targetId: result.targetId });
        } else {
          const responseText = removeSkillLabel(
            result.kind === 'image_workflow' || result.kind === 'video_workflow'
              || result.kind === 'storyboard_workflow' || result.kind === 'motion_capture_workflow'
              || result.kind === 'image_set_proposal' || result.kind === 'image_set_workflow' || result.kind === 'marketing_video_proposal'
              ? result.plan.summary : typeof result.message === 'string' ? result.message : '',
            skill,
          );
          emit({ type: 'token', token: responseText });
          if (result.kind === 'marketing_video_proposal') {
            emit({ type: 'marketing_video_proposal', marketingVideoProposal: { ...result.plan, summary: responseText }, replacesPending: continuation === 'proposal' });
          }
          if (result.kind === 'image_set_proposal' || result.kind === 'image_set_workflow') {
            if (searches && process.env.NODE_ENV === 'development') {
              console.info('[agent] 套图方案采用商品资料', result.plan.productSources?.length ?? 0, '条');
            }
            emit({ type: result.kind === 'image_set_workflow' ? 'image_set_workflow' : 'proposal', proposal: { ...result.plan, summary: responseText },
              replacesPending: continuation === 'proposal' });
          }
          if (result.kind === 'image_workflow' || result.kind === 'video_workflow'
            || result.kind === 'storyboard_workflow' || result.kind === 'motion_capture_workflow') {
            emit({ type: 'workflow', plan: { ...result.plan, summary: responseText },
              ...(result.kind === 'video_workflow' ? { videoProvider: videoProvider.provider } : {}) });
          }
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
