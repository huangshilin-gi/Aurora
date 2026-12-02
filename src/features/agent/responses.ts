import { Validator, type Schema } from '@cfworker/json-schema';
import { randomUUID } from 'node:crypto';
import type { AgentImageSetProposal, AgentImagePlan, AgentPlan, AgentVideoPlan } from '@/lib/workflow-types';
import { imagePlanAspectRatios, imagePlanSchema, imagePlanSizes, parseImagePlan, type AgentPlanningContext } from './plans';
import { createVideoPlanSchema, parseVideoPlan } from './video-plans';
import type { AgentSkill } from './skill-registry';

export const agentResponseToolName = 'submit_agent_response';

export type AgentResponse =
  | { kind: 'reply' | 'clarification'; message: string; plan: null }
  | { kind: 'image_workflow'; message: null; plan: AgentImagePlan }
  | { kind: 'image_set_proposal'; message: null; plan: AgentImageSetProposal }
  | { kind: 'image_set_confirmation'; message: null; proposalId: string }
  | { kind: 'video_workflow'; message: null; plan: AgentVideoPlan };

/** Bind the available models and image aliases into each request's schema. */
export function createAgentResponseSchema(context: AgentPlanningContext, models: string[], videoModel = '', skill?: AgentSkill): Schema {
  const selection = context.generation;
  const imageAvailable = models.length > 0 && selection?.kind !== 'video';
  const videoAvailable = Boolean(videoModel) && selection?.kind !== 'image';
  const allowImage = imageAvailable && (!skill || skill.executor === 'image-workflow');
  const allowVideo = videoAvailable && (!skill || skill.executor === 'video-workflow');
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
        count: { type: 'integer', enum: [selection.count] },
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
    required: ['title', 'summary', 'productInfo', 'globalStyle', 'items'],
    properties: {
      title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
      summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' },
      productInfo: {
        type: 'array', minItems: 1, maxItems: 20,
        description: '按当前技能要求整理的信息项。label 与 values 的语义由技能正文规定，不得添加技能未要求或上下文无依据的信息',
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
        type: 'array', minItems: 1, maxItems: 12,
        items: {
          type: 'object', additionalProperties: false,
          required: ['slot', 'direction', 'title', 'prompt', 'referenceNames', 'aspectRatio', 'size', 'model'],
          properties: {
            slot: { type: 'string', minLength: 1, maxLength: 40, pattern: '\\S', description: '稳定图位类别名，只使用白底图、场景图、卖点图、用户使用图或细节图，以便汇总数量' },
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
  const canReturnImageSetProposal = skill?.executor === 'image-set-workflow' && imageAvailable;
  const canConfirmImageSet = Boolean(canReturnImageSetProposal && context.pendingProposal?.skillId === skill?.id);
  const confirmationSchema: Schema = {
    type: 'object', additionalProperties: false, required: ['proposalId'],
    properties: { proposalId: { type: 'string', enum: canConfirmImageSet ? [context.pendingProposal!.id] : [] } },
  };
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'message', 'plan'],
    properties: {
      kind: { type: 'string', enum: ['reply', 'clarification', ...(allowImage ? ['image_workflow'] : []), ...(canReturnImageSetProposal ? ['image_set_proposal'] : []), ...(canConfirmImageSet ? ['image_set_confirmation'] : []), ...(allowVideo ? ['video_workflow'] : [])] },
      message: { type: ['string', 'null'], minLength: 1, maxLength: 4000, pattern: '\\S', description: 'reply 或 clarification 的中文回复；生成工单、套图方案或套图确认必须为 null' },
      plan: allowImage || allowVideo || canReturnImageSetProposal || canConfirmImageSet ? { anyOf: [...(allowImage ? [planSchema] : []), ...(allowVideo ? [createVideoPlanSchema(context, videoModel)] : []), ...(canReturnImageSetProposal ? [imageSetPlanSchema] : []), ...(canConfirmImageSet ? [confirmationSchema] : []), { type: 'null' }], description: '对应图片、视频工单、图片组方案或待确认图片组的确认动作' } : { type: 'null' },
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

export function parseAgentResponse(value: unknown, context: AgentPlanningContext, models: string[], requiredNames: string[], videoModel = '', skill?: AgentSkill): AgentResponse | null {
  // Generation settings belong to the UI, not the language model. Replace only these
  // trusted fields; unknown fields, references and workflow structure still fail validation.
  const selection = context.generation;
  if (selection && isRecord(value) && isRecord(value.plan)
    && ((selection.kind === 'image' && value.kind === 'image_workflow') || (selection.kind === 'video' && value.kind === 'video_workflow'))) {
    const { kind, ...specifications } = selection;
    value = { ...value, plan: { ...value.plan, ...specifications, ...(kind === 'video' ? { kind } : {}) } };
  }
  if (selection?.kind === 'image' && skill?.executor === 'image-set-workflow' && isRecord(value) && value.kind === 'image_set_proposal'
    && isRecord(value.plan) && Array.isArray(value.plan.items)) {
    const specifications = { model: selection.model, aspectRatio: selection.aspectRatio, size: selection.size };
    value = { ...value, plan: { ...value.plan, items: value.plan.items.map((item) => isRecord(item) ? { ...item, ...specifications } : item) } };
  }
  if (!new Validator(createAgentResponseSchema(context, models, videoModel, skill)).validate(value).valid) return null;
  const response = value as { kind: AgentResponse['kind']; message: string | null; plan: AgentPlan | AgentImageSetProposal | { proposalId: string } | null };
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
    if (response.message !== null || skill?.executor !== 'image-set-workflow' || !isRecord(response.plan)) return null;
    const source = response.plan as unknown as {
      title: string;
      summary: string;
      productInfo: Array<{ label: string; values: string[] }>;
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
      if (!plan) return null;
      items.push({ id: randomUUID(), slot: item.slot as string, direction: item.direction as string, plan });
    }
    return { kind: 'image_set_proposal', message: null, plan: {
      id: randomUUID(), skillId: skill.id, title: source.title.trim(), summary: source.summary.trim(),
      productInfo: source.productInfo.map(({ label, values }) => ({ label: label.trim(), values: values.map((entry) => entry.trim()) })),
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
