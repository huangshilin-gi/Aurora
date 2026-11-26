import { Validator, type Schema } from '@cfworker/json-schema';
import type { AgentImagePlan, AgentPlan, AgentVideoPlan } from '@/lib/workflow-types';
import { imagePlanSchema, parseImagePlan, type AgentPlanningContext } from './plans';
import { createVideoPlanSchema, parseVideoPlan } from './video-plans';

export const agentResponseToolName = 'submit_agent_response';

export type AgentResponse =
  | { kind: 'reply' | 'clarification'; message: string; plan: null }
  | { kind: 'image_workflow'; message: null; plan: AgentImagePlan }
  | { kind: 'video_workflow'; message: null; plan: AgentVideoPlan };

/** Bind the available models and image aliases into each request's schema. */
export function createAgentResponseSchema(context: AgentPlanningContext, models: string[], videoModel = ''): Schema {
  const selection = context.generation;
  const allowImage = models.length > 0 && selection?.kind !== 'video';
  const allowVideo = Boolean(videoModel) && selection?.kind !== 'image';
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
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'message', 'plan'],
    properties: {
      kind: { type: 'string', enum: ['reply', 'clarification', ...(allowImage ? ['image_workflow'] : []), ...(allowVideo ? ['video_workflow'] : [])] },
      message: { type: ['string', 'null'], minLength: 1, maxLength: 4000, pattern: '\\S', description: 'reply 或 clarification 的中文回复；image_workflow 或 video_workflow 必须为 null，解释填写在 plan.summary' },
      plan: allowImage || allowVideo ? { anyOf: [...(allowImage ? [planSchema] : []), ...(allowVideo ? [createVideoPlanSchema(context, videoModel)] : []), { type: 'null' }], description: '对应图片或视频工单；reply 或 clarification 必须为 null' } : { type: 'null' },
    },
  };
}

export function createAgentResponseTool(context: AgentPlanningContext, models: string[], strict: boolean, videoModel = '') {
  return {
    type: 'function' as const,
    function: {
      name: agentResponseToolName,
      description: '每轮必须且只调用一次，提交符合 schema 的回复、追问、图片或视频工单。只准备画布，不执行生成和深度处理，不允许提交任意节点、代码或其他操作。',
      parameters: createAgentResponseSchema(context, models, videoModel),
      // Native strict mode is optional for compatible providers; local schema validation is always mandatory.
      ...(strict ? { strict: true } : {}),
    },
  };
}

export function parseAgentResponse(value: unknown, context: AgentPlanningContext, models: string[], requiredNames: string[], videoModel = ''): AgentResponse | null {
  // Generation settings belong to the UI, not the language model. Replace only these
  // trusted fields; unknown fields, references and workflow structure still fail validation.
  const selection = context.generation;
  if (selection && isRecord(value) && isRecord(value.plan)
    && ((selection.kind === 'image' && value.kind === 'image_workflow') || (selection.kind === 'video' && value.kind === 'video_workflow'))) {
    const { kind, ...specifications } = selection;
    value = { ...value, plan: { ...value.plan, ...specifications, ...(kind === 'video' ? { kind } : {}) } };
  }
  if (!new Validator(createAgentResponseSchema(context, models, videoModel)).validate(value).valid) return null;
  const response = value as { kind: AgentResponse['kind']; message: string | null; plan: AgentPlan | null };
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
  if (response.plan !== null || typeof response.message !== 'string') return null;
  return { kind: response.kind, message: response.message.trim(), plan: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
