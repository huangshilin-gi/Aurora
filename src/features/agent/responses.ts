import { Validator, type Schema } from '@cfworker/json-schema';
import { randomUUID } from 'node:crypto';
import type { AgentImageSetProposal, AgentImagePlan, AgentVideoPlan } from '@/lib/workflow-types';
import { parseProductEvidence, parseWebSources } from '@/lib/web-sources';
import { imagePlanAspectRatios, imagePlanSchema, imagePlanSizes, maxImageSetPlanItems, parseImagePlan, type AgentPlanningContext } from './plans';
import { createVideoPlanSchema, parseVideoPlan } from './video-plans';
import type { AgentSkill } from './skill-registry';

export const agentResponseToolName = 'submit_agent_response';

export type AgentResponse =
  | { kind: 'reply' | 'clarification'; message: string; plan: null }
  | { kind: 'image_workflow'; message: null; plan: AgentImagePlan }
  | { kind: 'image_revision'; message: null; targetId: string; plan: AgentImagePlan }
  | { kind: 'image_set_proposal'; message: null; plan: AgentImageSetProposal }
  | { kind: 'image_set_confirmation'; message: null; proposalId: string }
  | { kind: 'video_workflow'; message: null; plan: AgentVideoPlan };

/** Bind the available models and image aliases into each request's schema. */
export function createAgentResponseSchema(context: AgentPlanningContext, models: string[], videoModel = '', skill?: AgentSkill): Schema {
  const selection = context.generation;
  const imageAvailable = models.length > 0 && selection?.kind !== 'video';
  const videoAvailable = Boolean(videoModel) && selection?.kind !== 'image';
  const allowImage = !context.revisionTargetId && imageAvailable && (!skill || skill.executor === 'image-workflow');
  const allowVideo = !context.revisionTargetId && videoAvailable && (!skill || skill.executor === 'video-workflow');
  const names = context.images.map((image) => image.referenceName);
  const planSchema: Schema = {
    ...imagePlanSchema,
    properties: {
      ...imagePlanSchema.properties,
      model: { ...imagePlanSchema.properties.model, enum: models },
      ...(selection?.kind === 'image' ? {
        model: { type: 'string', enum: [selection.model] },
        aspectRatio: { type: 'string', enum: [selection.aspectRatio] },
        size: { type: 'string', enum: [selection.size] },
      } : {}),
      referenceNames: {
        ...imagePlanSchema.properties.referenceNames,
        maxItems: Math.min(names.length, 16),
        items: { type: 'string', ...(names.length ? { enum: names } : {}) },
      },
    },
  };
  const imageSetPlanSchema: Schema = {
    type: 'object', additionalProperties: false,
    required: ['title', 'summary', 'productInfo', 'globalStyle', 'items', ...(context.productSearchResults ? ['productSourceUrls'] : []),
      ...(context.productProfile ? ['updatedProductFields'] : [])],
    properties: {
      ...(context.productProfile ? { updatedProductFields: {
        type: 'array', uniqueItems: true, items: { type: 'string', enum: context.productProfile.productInfo.map(({ label }) => label) },
        description: '仅在用户明确纠正或本轮有新证据时，填写需要更新的已有商品字段名，并在 productInfo 中给出更新后的完整值。只调整图位或视觉布局时填空数组。',
      } } : {}),
      ...(context.productSearchResults ? { productSourceUrls: {
        type: 'array', maxItems: 8, uniqueItems: true,
        items: { type: 'string', maxLength: 2048 },
        description: '只填写实际用来核对同款商品的 productSearchResults 原始 URL。不确定或没有可用依据时返回空数组。',
      } } : {}),
      title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
      summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' },
      productInfo: {
        type: 'array', minItems: context.productProfile ? 0 : 1, maxItems: 20,
        description: '按当前技能要求整理的信息项。复用的商品字段由工单保留，可省略未更新的字段。label 与 values 的语义由技能正文规定。',
        items: {
          type: 'object', additionalProperties: false, required: ['label', 'values'],
          properties: {
            label: { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' },
            values: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } },
          },
        },
      },
      globalStyle: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' },
      items: {
        type: 'array', minItems: 1, maxItems: skill?.maxImageSetItems ?? maxImageSetPlanItems,
        items: {
          type: 'object', additionalProperties: false,
          required: ['slot', 'direction', 'title', 'prompt', 'referenceNames', 'aspectRatio', 'size', 'model'],
          properties: {
            slot: { type: 'string', minLength: 1, maxLength: 40, pattern: '\\S', description: '按技能和用户指定的用途填写图位分类，同类图位使用相同分类' },
            direction: { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S' },
            title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
            prompt: { type: 'string', minLength: 1, maxLength: 12000, pattern: '\\S' },
            referenceNames: {
              type: 'array', maxItems: 16,
              items: { type: 'string', ...(names.length ? { enum: names } : {}) },
            },
            aspectRatio: { type: 'string', enum: selection?.kind === 'image' ? [selection.aspectRatio] : imagePlanAspectRatios },
            size: { type: 'string', enum: selection?.kind === 'image' ? [selection.size] : imagePlanSizes },
            model: { type: 'string', enum: selection?.kind === 'image' ? [selection.model] : models },
          },
        },
      },
    },
  };
  const canReturnImageSetProposal = !context.revisionTargetId && skill?.executor === 'image-set-workflow' && imageAvailable;
  const revisionTargets = context.revisionTargetId
    ? context.imageRevisionTargets?.filter(({ id }) => id === context.revisionTargetId) ?? []
    : models.length && (!skill || skill.supportsImageRevision) ? context.imageRevisionTargets ?? [] : [];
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
  const confirmationSchema: Schema = {
    type: 'object', additionalProperties: false, required: ['proposalId'],
    properties: { proposalId: { type: 'string', enum: canConfirmImageSet ? [context.pendingProposal!.id] : [] } },
  };
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'message', 'plan'],
    properties: {
      kind: { type: 'string', enum: ['reply', 'clarification', ...(allowImage ? ['image_workflow'] : []), ...(revisionTargets.length ? ['image_revision'] : []), ...(canReturnImageSetProposal ? ['image_set_proposal'] : []), ...(canConfirmImageSet ? ['image_set_confirmation'] : []), ...(allowVideo ? ['video_workflow'] : [])] },
      message: { type: ['string', 'null'], minLength: 1, maxLength: 4000, pattern: '\\S', description: 'reply 或 clarification 的中文回复；生成工单、图片方案或方案确认必须为 null' },
      plan: { anyOf: [...(allowImage ? [planSchema] : []), ...(revisionTargets.length ? [imageRevisionSchema] : []), ...(allowVideo ? [createVideoPlanSchema(context, videoModel)] : []), ...(canReturnImageSetProposal ? [imageSetPlanSchema] : []), ...(canConfirmImageSet ? [confirmationSchema] : []), { type: 'null' }], description: '对应图片、视频工单、图片组方案、单图续改或确认动作' },
    },
  };
}

export function createAgentResponseTool(context: AgentPlanningContext, models: string[], strict: boolean, videoModel = '', skill?: AgentSkill) {
  return {
    type: 'function' as const,
    function: {
      name: agentResponseToolName,
      description: '每轮必须且只调用一次，提交符合 schema 的回复、追问、图片或视频工单。只准备画布，不执行生成和深度处理，不允许提交任意节点、代码或其他操作。',
      parameters: createAgentResponseSchema(context, models, videoModel, skill),
      // Native strict mode is optional for compatible providers; local schema validation is always mandatory.
      ...(strict ? { strict: true } : {}),
    },
  };
}

export function parseAgentResponse(value: unknown, context: AgentPlanningContext, models: string[], requiredNames: string[], videoModel = '', skill?: AgentSkill, explicitNames = requiredNames): AgentResponse | null {
  if (isRecord(value) && value.kind === 'image_revision' && value.message === 'null') value = { ...value, message: null };
  // Apply the selected model and display settings while validating the planned count or duration.
  const selection = context.generation;
  if (selection && isRecord(value) && isRecord(value.plan)
    && ((selection.kind === 'image' && value.kind === 'image_workflow') || (selection.kind === 'video' && value.kind === 'video_workflow'))) {
    const specifications = selection.kind === 'image' ? { size: selection.size } : { kind: 'video', resolution: selection.resolution };
    value = { ...value, plan: { ...value.plan, model: selection.model, aspectRatio: selection.aspectRatio, ...specifications } };
  }
  if (selection?.kind === 'image' && skill?.executor === 'image-set-workflow' && isRecord(value) && value.kind === 'image_set_proposal'
    && isRecord(value.plan) && Array.isArray(value.plan.items)) {
    const specifications = { model: selection.model, aspectRatio: selection.aspectRatio, size: selection.size };
    value = { ...value, plan: { ...value.plan, items: value.plan.items.map((item) => isRecord(item) ? { ...item, ...specifications } : item) } };
  }
  if (context.productSearchResults && isRecord(value) && value.kind === 'image_set_proposal'
    && isRecord(value.plan) && value.plan.productSourceUrls === undefined) {
    value = { ...value, plan: { ...value.plan, productSourceUrls: [] } };
  }
  if (context.productProfile && isRecord(value) && value.kind === 'image_set_proposal'
    && isRecord(value.plan) && value.plan.updatedProductFields === undefined) {
    value = { ...value, plan: { ...value.plan, updatedProductFields: [] } };
  }
  if (!new Validator(createAgentResponseSchema(context, models, videoModel, skill)).validate(value).valid) return null;
  const response = value as { kind: AgentResponse['kind']; message: string | null; plan: unknown };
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
  if (response.kind === 'video_workflow') {
    if (response.message !== null) return null;
    const plan = parseVideoPlan(response.plan, context, videoModel, requiredNames);
    return plan ? { kind: 'video_workflow', message: null, plan } : null;
  }
  if (response.kind === 'image_workflow') {
    if (response.message !== null) return null;
    const plan = parseImagePlan(response.plan, context, models, requiredNames);
    return plan ? { kind: 'image_workflow', message: null, plan } : null;
  }
  if (response.kind === 'image_set_proposal') {
    // Some compatible model endpoints serialize the empty message as "null".
    if ((response.message !== null && response.message !== 'null') || skill?.executor !== 'image-set-workflow' || !isRecord(response.plan)) return null;
    const source = response.plan as unknown as {
      title: string;
      summary: string;
      productInfo: Array<{ label: string; values: string[] }>;
      productSourceUrls?: string[];
      updatedProductFields?: string[];
      globalStyle: string;
      items: Array<Record<string, unknown>>;
    };
    const items: AgentImageSetProposal['items'] = [];
    for (const item of source.items) {
      const plan = parseImagePlan({
        title: item.title,
        summary: item.direction,
        prompt: item.prompt,
        referenceNames: item.referenceNames,
        aspectRatio: item.aspectRatio,
        size: item.size,
        model: item.model,
        count: 1,
      }, context, models, requiredNames);
      if (!plan || (skill.requires?.includes('product-image') && !plan.referenceNames.length)) return null;
      items.push({ id: randomUUID(), slot: item.slot as string, direction: item.direction as string, plan });
    }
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
    const productInfo = new Map(oldProductInfo?.map((row) => [row.label, row]));
    const updated = new Set(source.updatedProductFields);
    for (const { label, values } of source.productInfo) {
      const field = label.trim();
      if (!productInfo.has(field) || updated.has(field)) productInfo.set(field, { label: field, values: values.map((entry) => entry.trim()) });
    }
    return { kind: 'image_set_proposal', message: null, plan: {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
