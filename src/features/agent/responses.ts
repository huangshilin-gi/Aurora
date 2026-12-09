import { Validator, type Schema } from '@cfworker/json-schema';
import { randomUUID } from 'node:crypto';
import type { AgentImageSetProposal, AgentImagePlan, AgentMarketingVideoProposal, AgentMarketingVideoProposalDraft, AgentMotionCapturePlan, AgentProductProfile, AgentStoryboardPlan, AgentVideoPlan } from '@/lib/workflow-types';
import { parseProductEvidence, parseWebSources } from '@/lib/web-sources';
import type { ImageModelOption } from '@/features/image-generation/types';
import { imagePlanAspectRatios, imagePlanSchema, imagePlanSizes, maxImageSetPlanItems, parseImagePlan, createAgentMotionCapturePlanSchema, createAgentStoryboardPlanSchema, parseAgentMotionCapturePlan, parseAgentStoryboardPlan, type AgentPlanningContext } from './plans';
import { resolveImageOutput } from './image-output-planner';
import { createVideoPlanSchema, parseVideoPlan } from './video-plans';
import type { AgentSkill } from './skill-registry';
import { agentToolPrompts } from './prompt';
import { createMarketingVideoProposal, createMarketingVideoProposalSchema, parseMarketingVideoProposalDraft } from './marketing-video-proposals';

export const agentResponseToolName = 'submit_agent_response';

export type AgentResponse =
  | { kind: 'reply' | 'clarification'; message: string; plan: null }
  | { kind: 'product_research_reply'; message: string; profile: AgentProductProfile }
  | { kind: 'image_workflow'; message: null; plan: AgentImagePlan }
  | { kind: 'image_revision'; message: null; targetId: string; plan: AgentImagePlan }
  | { kind: 'image_set_proposal' | 'image_set_workflow'; message: null; plan: AgentImageSetProposal }
  | { kind: 'image_set_confirmation'; message: null; proposalId: string }
  | { kind: 'marketing_video_proposal'; message: null; plan: AgentMarketingVideoProposal }
  | { kind: 'marketing_video_confirmation'; message: null; proposalId: string }
  | { kind: 'video_workflow'; message: null; plan: AgentVideoPlan }
  | { kind: 'storyboard_workflow'; message: null; plan: AgentStoryboardPlan }
  | { kind: 'motion_capture_workflow'; message: null; plan: AgentMotionCapturePlan };

export type AgentResponsePlanningOptions = {
  preferredImageModel?: string;
  imageModels?: ImageModelOption[];
  userPrompt?: string;
};

function productInfoKey(row: AgentProductProfile['productInfo'][number]) {
  return `${row.label}${row.referenceNames?.length ? ` @${row.referenceNames.join(', @')}` : ''}`;
}

/** Bind the available models and image aliases into each request's schema. */
export function createAgentResponseSchema(context: AgentPlanningContext, models: string[], videoModel = '', skill?: AgentSkill): Schema {
  const selection = context.generation;
  const imageAvailable = context.generationEnabled !== false && models.length > 0 && selection?.kind !== 'video';
  const videoAvailable = context.generationEnabled !== false && Boolean(videoModel) && selection?.kind !== 'image';
  const allowImage = !context.revisionTargetId && imageAvailable && (!skill || skill.executor === 'image-workflow');
  const allowVideo = !context.revisionTargetId && videoAvailable && (!skill || skill.executor === 'video-workflow');
  const names = context.images.map((image) => image.referenceName);
  const planSchema: Schema = {
    ...imagePlanSchema,
    properties: {
      ...imagePlanSchema.properties,
      model: { ...imagePlanSchema.properties.model, enum: models },
      ...(selection?.kind === 'image' ? {
        model: { type: 'string', enum: selection.modelMode === 'auto' ? models : [selection.model] },
        aspectRatio: { type: 'string', enum: selection.aspectRatioMode === 'auto' ? imagePlanAspectRatios : [selection.aspectRatio] },
        size: { type: 'string', enum: selection.sizeMode === 'auto' ? imagePlanSizes : [selection.size] },
      } : {}),
      referenceNames: {
        ...imagePlanSchema.properties.referenceNames,
        maxItems: Math.min(names.length, 16),
        items: { type: 'string', ...(names.length ? { enum: names } : {}) },
      },
    },
  };
  const productInfoSchema: Schema = {
    type: 'array', maxItems: 20,
    items: {
      type: 'object', additionalProperties: false, required: ['label', 'values'],
      properties: {
        label: { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' },
        values: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } },
        referenceNames: { type: 'array', minItems: 1, maxItems: 16, uniqueItems: true, items: { type: 'string', enum: names } },
      },
    },
  };
  const researchReplySchema: Schema = {
    type: 'object', additionalProperties: false, required: ['productInfo'],
    properties: { productInfo: { ...productInfoSchema, minItems: 1, description: agentToolPrompts.response.productResearchReply } },
  };
  const imageSetPlanSchema: Schema = {
    type: 'object', additionalProperties: false,
    required: ['title', 'summary', 'productInfo', 'globalStyle', 'items', ...(context.productSearchResults ? ['productSourceUrls'] : []),
      ...(context.productProfile ? ['updatedProductFields'] : [])],
    properties: {
      ...(context.productProfile ? { updatedProductFields: {
        type: 'array', uniqueItems: true, items: { type: 'string', enum: context.productProfile.productInfo.map(productInfoKey) },
        description: agentToolPrompts.response.updatedProductFields,
      } } : {}),
      ...(context.productSearchResults ? { productSourceUrls: {
        type: 'array', maxItems: 8, uniqueItems: true,
        items: { type: 'string', maxLength: 2048 },
        description: agentToolPrompts.response.productSourceUrls,
      } } : {}),
      title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
      summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' },
      productInfo: {
        ...productInfoSchema, minItems: context.productProfile ? 0 : 1,
        description: agentToolPrompts.response.productInfo,
      },
      globalStyle: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' },
      items: {
        type: 'array', minItems: 1, maxItems: skill?.maxImageSetItems ?? maxImageSetPlanItems,
        items: {
          type: 'object', additionalProperties: false,
          required: ['slot', 'direction', 'title', 'prompt', 'referenceNames', 'aspectRatio', 'size', 'model'],
          properties: {
            slot: { type: 'string', minLength: 1, maxLength: 40, pattern: '\\S', description: agentToolPrompts.response.slot },
            direction: { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S' },
            title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
            prompt: { type: 'string', minLength: 1, maxLength: 12000, pattern: '\\S' },
            referenceNames: {
              type: 'array', maxItems: 16,
              items: { type: 'string', ...(names.length ? { enum: names } : {}) },
            },
            aspectRatio: { type: 'string', enum: selection?.kind === 'image' && selection.aspectRatioMode !== 'auto' ? [selection.aspectRatio] : imagePlanAspectRatios },
            size: { type: 'string', enum: selection?.kind === 'image' && selection.sizeMode !== 'auto' ? [selection.size] : imagePlanSizes },
            model: { type: 'string', enum: selection?.kind === 'image' && selection.modelMode !== 'auto' ? [selection.model] : models },
          },
        },
      },
    },
  };
  const canReturnImageSetProposal = !context.revisionTargetId && skill?.executor === 'image-set-workflow' && imageAvailable;
  const canReturnImageSetWorkflow = canReturnImageSetProposal && !context.pendingProposal && !context.requiresImageSetConfirmation;
  const canReturnStoryboard = !context.revisionTargetId && context.images.length > 0;
  const canReturnMotionCapture = !context.revisionTargetId && Boolean(context.videos?.length);
  const revisionTargets = context.revisionTargetId
    ? context.imageRevisionTargets?.filter(({ id }) => id === context.revisionTargetId) ?? []
    : context.generationEnabled !== false && models.length && (!skill || skill.supportsImageRevision) ? context.imageRevisionTargets ?? [] : [];
  const imageRevisionSchema: Schema = {
    type: 'object', additionalProperties: false, required: ['targetId', 'prompt', 'summary', 'referenceNames'],
    properties: {
      targetId: { type: 'string', enum: revisionTargets.map(({ id }) => id) },
      prompt: imagePlanSchema.properties.prompt,
      summary: imagePlanSchema.properties.summary,
      referenceNames: planSchema.properties?.referenceNames ?? imagePlanSchema.properties.referenceNames,
    },
  };
  const canConfirmImageSet = Boolean(canReturnImageSetProposal && context.pendingProposal?.skillId === skill?.id);
  const canReturnMarketingVideoProposal = !context.revisionTargetId && skill?.executor === 'marketing-video-workflow' && videoAvailable;
  const canConfirmMarketingVideo = Boolean(canReturnMarketingVideoProposal
    && context.pendingMarketingVideoProposal?.skillId === skill?.id);
  const confirmationSchema: Schema = {
    type: 'object', additionalProperties: false, required: ['proposalId'],
    properties: { proposalId: { type: 'string', enum: canConfirmImageSet ? [context.pendingProposal!.id] : [] } },
  };
  const marketingVideoConfirmationSchema: Schema = {
    type: 'object', additionalProperties: false, required: ['proposalId'],
    properties: { proposalId: { type: 'string', enum: canConfirmMarketingVideo ? [context.pendingMarketingVideoProposal!.id] : [] } },
  };
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'message', 'plan'],
    properties: {
      kind: { type: 'string', enum: ['reply', 'clarification', ...(context.productResearchTarget ? ['product_research_reply'] : []), ...(allowImage ? ['image_workflow'] : []), ...(revisionTargets.length ? ['image_revision'] : []), ...(canReturnImageSetProposal ? ['image_set_proposal'] : []), ...(canReturnImageSetWorkflow ? ['image_set_workflow'] : []), ...(canConfirmImageSet ? ['image_set_confirmation'] : []), ...(canReturnMarketingVideoProposal ? ['marketing_video_proposal'] : []), ...(canConfirmMarketingVideo ? ['marketing_video_confirmation'] : []), ...(allowVideo ? ['video_workflow'] : []), ...(canReturnStoryboard ? ['storyboard_workflow'] : []), ...(canReturnMotionCapture ? ['motion_capture_workflow'] : [])],
        description: agentToolPrompts.response.kind },
      message: { type: ['string', 'null'], minLength: 1, maxLength: 4000, pattern: '\\S', description: agentToolPrompts.response.message },
      plan: { anyOf: [...(allowImage ? [planSchema] : []), ...(revisionTargets.length ? [imageRevisionSchema] : []), ...(allowVideo ? [createVideoPlanSchema(context, videoModel)] : []), ...(canReturnMarketingVideoProposal ? [createMarketingVideoProposalSchema(context, videoModel)] : []), ...(canReturnImageSetProposal ? [imageSetPlanSchema] : []), ...(canConfirmImageSet ? [confirmationSchema] : []), ...(canConfirmMarketingVideo ? [marketingVideoConfirmationSchema] : []), ...(context.productResearchTarget ? [researchReplySchema] : []), ...(canReturnStoryboard ? [createAgentStoryboardPlanSchema(context)] : []), ...(canReturnMotionCapture ? [createAgentMotionCapturePlanSchema(context)] : []), { type: 'null' }], description: agentToolPrompts.response.plan },
    },
  };
}

export function createAgentResponseTool(context: AgentPlanningContext, models: string[], strict: boolean, videoModel = '', skill?: AgentSkill) {
  return {
    type: 'function' as const,
    function: {
      name: agentResponseToolName,
      description: agentToolPrompts.response.tool,
      parameters: createAgentResponseSchema(context, models, videoModel, skill),
      // Native strict mode is optional for compatible providers; local schema validation is always mandatory.
      ...(strict ? { strict: true } : {}),
    },
  };
}

export function parseAgentResponse(value: unknown, context: AgentPlanningContext, models: string[], requiredNames: string[], videoModel = '', skill?: AgentSkill, explicitNames = requiredNames, planningOptions: AgentResponsePlanningOptions = {}): AgentResponse | null {
  if (isRecord(value) && value.kind === 'image_revision' && value.message === 'null') value = { ...value, message: null };
  // Apply the selected model and display settings while validating the planned count or duration.
  const selection = context.generation;
  if (selection && isRecord(value) && isRecord(value.plan)
    && ((selection.kind === 'image' && value.kind === 'image_workflow') || (selection.kind === 'video' && value.kind === 'video_workflow'))) {
    const specifications = selection.kind === 'image' ? {
      ...(selection.modelMode !== 'auto' ? { model: selection.model } : {}),
      ...(selection.aspectRatioMode !== 'auto' ? { aspectRatio: selection.aspectRatio } : {}),
      ...(selection.sizeMode !== 'auto' ? { size: selection.size } : {}),
    } : { model: selection.model, aspectRatio: selection.aspectRatio, kind: 'video', resolution: selection.resolution };
    value = { ...value, plan: { ...value.plan, ...specifications } };
  }
  if (selection?.kind === 'image' && skill?.executor === 'image-set-workflow' && isRecord(value) && isImageSetResponse(value.kind)
    && isRecord(value.plan) && Array.isArray(value.plan.items)) {
    const specifications = {
      ...(selection.modelMode !== 'auto' ? { model: selection.model } : {}),
      ...(selection.aspectRatioMode !== 'auto' ? { aspectRatio: selection.aspectRatio } : {}),
      ...(selection.sizeMode !== 'auto' ? { size: selection.size } : {}),
    };
    value = { ...value, plan: { ...value.plan, items: value.plan.items.map((item) => isRecord(item) ? { ...item, ...specifications } : item) } };
  }
  if (context.productSearchResults && isRecord(value) && isImageSetResponse(value.kind)
    && isRecord(value.plan) && value.plan.productSourceUrls === undefined) {
    value = { ...value, plan: { ...value.plan, productSourceUrls: [] } };
  }
  if (context.productProfile && isRecord(value) && isImageSetResponse(value.kind)
    && isRecord(value.plan) && value.plan.updatedProductFields === undefined) {
    value = { ...value, plan: { ...value.plan, updatedProductFields: [] } };
  }
  if (!new Validator(createAgentResponseSchema(context, models, videoModel, skill)).validate(value).valid) return null;
  const response = value as { kind: AgentResponse['kind']; message: string | null; plan: unknown };
  if (response.kind === 'product_research_reply') {
    if (!context.productResearchTarget || !response.message || !isRecord(response.plan) || !Array.isArray(response.plan.productInfo)) return null;
    const previous = context.productProfile;
    const rows = new Map(previous?.productInfo.map((row) => [productInfoKey(row), row]));
    for (const { label, values, referenceNames } of response.plan.productInfo) {
      const field = label.trim();
      const confirmed = values.map((value: string) => value.trim()).filter((value: string) => value && value !== '未提供');
      const scope = referenceNames?.length ? referenceNames
        : context.productResearchTarget.referenceNames.length === 1 ? context.productResearchTarget.referenceNames : undefined;
      const row = { label: field, values: confirmed, ...(scope ? { referenceNames: scope } : {}) };
      if (confirmed.length) rows.set(productInfoKey(row), row);
    }
    const sources = [...(context.productSearchResults ?? []), ...(previous?.productSources ?? [])];
    const evidence = [...(context.productSearchArchive ?? []), ...(previous?.productEvidence ?? [])];
    return { kind: 'product_research_reply', message: response.message.trim(), profile: {
      ...previous, ...context.productResearchTarget,
      productInfo: [...rows.values()].slice(0, 20), productSources: parseWebSources(sources), productEvidence: parseProductEvidence(evidence),
      productResearchStatus: context.productResearchStatus,
    } };
  }
  if (response.kind === 'image_revision') {
    if (response.message !== null || !isRecord(response.plan)) return null;
    const { targetId, ...patch } = response.plan;
    const target = context.imageRevisionTargets?.find(({ id }) => id === targetId);
    if (!target) return null;
    const plan = parseImagePlan({ ...target.plan, ...patch, count: 1 }, context, models,
      explicitNames.filter((name) => name.toLowerCase() !== target.referenceName?.toLowerCase()));
    return plan ? { kind: 'image_revision', message: null, targetId: target.id, plan } : null;
  }
  if (response.kind === 'image_set_confirmation') {
    const proposalId = (response.plan as { proposalId?: unknown } | null)?.proposalId;
    if (response.message !== null || skill?.executor !== 'image-set-workflow' || !context.pendingProposal
      || context.pendingProposal.skillId !== skill.id || typeof proposalId !== 'string'
      || proposalId !== context.pendingProposal.id) return null;
    return { kind: 'image_set_confirmation', message: null, proposalId };
  }
  if (response.kind === 'marketing_video_confirmation') {
    const proposalId = (response.plan as { proposalId?: unknown } | null)?.proposalId;
    const pending = context.pendingMarketingVideoProposal;
    if (response.message !== null || skill?.executor !== 'marketing-video-workflow' || !pending
      || pending.skillId !== skill.id || typeof proposalId !== 'string' || proposalId !== pending.id) return null;
    return { kind: 'marketing_video_confirmation', message: null, proposalId };
  }
  if (response.kind === 'marketing_video_proposal') {
    if (response.message !== null || skill?.executor !== 'marketing-video-workflow') return null;
    const draft = parseMarketingVideoProposalDraft(response.plan, context, videoModel, requiredNames);
    return draft ? { kind: 'marketing_video_proposal', message: null, plan: createMarketingVideoProposal(draft, skill.id) } : null;
  }
  if (response.kind === 'video_workflow') {
    if (response.message !== null) return null;
    const plan = parseVideoPlan(response.plan, context, videoModel, requiredNames);
    return plan ? { kind: 'video_workflow', message: null, plan } : null;
  }
  if (response.kind === 'storyboard_workflow') {
    if (response.message !== null) return null;
    const plan = parseAgentStoryboardPlan(response.plan, context, requiredNames);
    return plan ? { kind: 'storyboard_workflow', message: null, plan } : null;
  }
  if (response.kind === 'motion_capture_workflow') {
    if (response.message !== null) return null;
    const plan = parseAgentMotionCapturePlan(response.plan, context, requiredNames);
    return plan ? { kind: 'motion_capture_workflow', message: null, plan } : null;
  }
  if (response.kind === 'image_workflow') {
    if (response.message !== null) return null;
    const resolvedPlan = resolveAutomaticImagePlan(response.plan, context, models, skill, planningOptions);
    const plan = parseImagePlan(resolvedPlan, context, models, requiredNames);
    return plan ? { kind: 'image_workflow', message: null, plan } : null;
  }
  if (isImageSetResponse(response.kind)) {
    // Some compatible model endpoints serialize the empty message as "null".
    if ((response.message !== null && response.message !== 'null') || skill?.executor !== 'image-set-workflow' || !isRecord(response.plan)) return null;
    const source = response.plan as unknown as {
      title: string;
      summary: string;
      productInfo: Array<{ label: string; values: string[]; referenceNames?: string[] }>;
      productSourceUrls?: string[];
      updatedProductFields?: string[];
      globalStyle: string;
      items: Array<Record<string, unknown>>;
    };
    const items: AgentImageSetProposal['items'] = [];
    for (const item of source.items) {
      const itemPlan = resolveAutomaticImagePlan({
        title: item.title,
        summary: item.direction,
        prompt: item.prompt,
        referenceNames: item.referenceNames,
        aspectRatio: item.aspectRatio,
        size: item.size,
        model: item.model,
        count: 1,
      }, context, models, skill, planningOptions, `${item.slot} ${item.direction}`);
      const plan = parseImagePlan(itemPlan, context, models, []);
      if (!plan || (skill.requires?.includes('product-image') && !plan.referenceNames.length)) return null;
      items.push({ id: randomUUID(), slot: item.slot as string, direction: item.direction as string, plan });
    }
    const referencedNames = new Set(items.flatMap(({ plan }) => plan.referenceNames.map((name) => name.toLocaleLowerCase())));
    const requiredPlanNames = context.pendingProposal ? explicitNames : requiredNames;
    if (requiredPlanNames.some((name) => !referencedNames.has(name.toLocaleLowerCase()))) return null;
    const pending = context.pendingProposal;
    const references = (entries: AgentImageSetProposal['items']) => [...new Set(entries.flatMap(({ plan }) => plan.referenceNames.map((name) => name.toLowerCase())))].sort().join(',');
    const matchedSources = context.productSearchResults?.filter(({ url }) => source.productSourceUrls?.includes(url));
    if (matchedSources && matchedSources.length !== source.productSourceUrls?.length) return null;
    const profile = context.productProfile;
    const pendingMatches = pending && references(pending.items) === references(items);
    const oldSources = profile?.productSources ?? (pendingMatches ? pending.productSources : undefined);
    const productSources = parseWebSources([...(matchedSources ?? []), ...(oldSources ?? [])]);
    const oldProductEvidence = profile?.productEvidence ?? (pendingMatches ? pending?.productEvidence : undefined);
    const searchedArchive = context.productSearchArchive ?? context.productSearchResults ?? [];
    const productEvidence = parseProductEvidence([...searchedArchive, ...(oldProductEvidence ?? [])]);
    const oldProductInfo = profile?.productInfo ?? (pendingMatches ? (Array.isArray(pending?.productInfo) ? pending.productInfo : pending?.productInfo ? [
      { label: '商品名称', values: [pending.productInfo.product] },
      { label: '类目', values: [pending.productInfo.category] },
      { label: '卖点池', values: pending.productInfo.sellingPoints },
    ] : undefined) : undefined);
    const productInfo = new Map(oldProductInfo?.map((row) => [productInfoKey(row), row]));
    const updated = new Set(source.updatedProductFields);
    for (const { label, values, referenceNames } of source.productInfo) {
      const field = label.trim();
      const row = { label: field, values: values.map((entry) => entry.trim()), ...(referenceNames?.length ? { referenceNames } : {}) };
      const key = productInfoKey(row);
      if (!skill.reusableProductFields?.length || !productInfo.has(key) || updated.has(key)) productInfo.set(key, row);
    }
    return { kind: response.kind, message: null, plan: {
      id: randomUUID(), skillId: skill.id, title: source.title.trim(), summary: source.summary.trim(),
      productInfo: [...productInfo.values()].slice(0, 20),
      ...(productSources?.length ? { productSources } : {}),
      ...(skill.reusableProductFields?.length && productEvidence.length ? { productEvidence } : {}),
      ...((context.productSearchArchive !== undefined ? context.productResearchStatus
        : profile?.productResearchStatus ?? (pendingMatches ? pending?.productResearchStatus : undefined))
        ? { productResearchStatus: context.productSearchArchive !== undefined ? context.productResearchStatus
          : profile?.productResearchStatus ?? pending?.productResearchStatus } : {}),
      globalStyle: source.globalStyle.trim(),
      status: 'awaiting_confirmation', items,
    } };
  }
  if (response.plan !== null || typeof response.message !== 'string') return null;
  return { kind: response.kind, message: response.message.trim(), plan: null };
}

function resolveAutomaticImagePlan(value: unknown, context: AgentPlanningContext, models: string[], skill: AgentSkill | undefined,
  planningOptions: AgentResponsePlanningOptions, itemDescription = '') {
  const selection = context.generation?.kind === 'image' ? context.generation : undefined;
  if (!isRecord(value) || !selection || (selection.modelMode !== 'auto' && selection.aspectRatioMode !== 'auto' && selection.sizeMode !== 'auto')) {
    return value;
  }
  const output = resolveImageOutput({
    userPrompt: planningOptions.userPrompt ?? '',
    itemDescription: [itemDescription, value.title, value.summary, value.prompt].filter((part) => typeof part === 'string').join('\n'),
    model: typeof value.model === 'string' ? value.model : '',
    aspectRatio: typeof value.aspectRatio === 'string' ? value.aspectRatio : '',
    size: typeof value.size === 'string' ? value.size : '',
    referenceNames: Array.isArray(value.referenceNames) ? value.referenceNames.filter((name): name is string => typeof name === 'string') : [],
    sourceImages: context.images,
    selection,
    skill,
    models,
    modelOptions: planningOptions.imageModels ?? models.map((model) => ({ value: model, label: model })),
    preferredModel: planningOptions.preferredImageModel ?? models[0] ?? '',
  });
  return { ...value, ...output };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isImageSetResponse(kind: unknown): kind is 'image_set_proposal' | 'image_set_workflow' {
  return kind === 'image_set_proposal' || kind === 'image_set_workflow';
}
