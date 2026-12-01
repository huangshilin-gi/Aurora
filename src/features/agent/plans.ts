import { Validator, type Schema } from '@cfworker/json-schema';
import type { AgentImagePlan, AgentPlan } from '@/lib/workflow-types';
import { extractMentionedReferenceNames, referenceNamePattern } from '@/features/image-generation/references';
import { parseVideoPlan } from './video-plans';
import { maxImageCount } from '@/features/image-generation/count';
import { imagePlanAspectRatios, imagePlanSizes, type AgentGenerationSelection } from './generation-settings';

export { imagePlanAspectRatios, imagePlanSizes } from './generation-settings';
export type AgentPlanningContext = {
  images: Array<{ referenceName: string; fileName: string }>;
  videos?: Array<{ referenceName: string; fileName: string; durationSeconds?: number }>;
  audios?: Array<{ referenceName: string; fileName: string; durationSeconds?: number }>;
  previousPlan?: AgentPlan;
  generation?: AgentGenerationSelection;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The model contract and runtime validation use the same JSON Schema. */
export const imagePlanSchema = {
  type: 'object', additionalProperties: false,
  required: ['title', 'summary', 'prompt', 'referenceNames', 'aspectRatio', 'size', 'model', 'count'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S', description: '简短的方案名称' },
    summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S', description: '用中文简要说明如何连接素材、填写提示词和设置参数，并说明方案提交后会自动生成。不要声称生成已完成' },
    prompt: { type: 'string', minLength: 1, maxLength: 12_000, pattern: '\\S', description: '生图节点的完整提示词。保留用户的主体、背景、动作与构图要求；修改需合并上一版提示词。@引用必须使用给定素材名' },
    referenceNames: { type: 'array', items: { type: 'string', pattern: referenceNamePattern.source }, maxItems: 16, description: '提示词中所有唯一@引用，按首次出现顺序排列；保留用户本轮全部显式引用' },
    aspectRatio: { type: 'string', enum: imagePlanAspectRatios },
    size: { type: 'string', enum: imagePlanSizes },
    model: { type: 'string', minLength: 1, description: '系统提供的可用生图模型名称' },
    count: { type: 'integer', minimum: 1, maximum: maxImageCount, description: '生成张数。用户说3张就填3，交给同一个生图节点一次请求生成；未指定时沿用上一图片方案，否则默认1张' },
  },
} satisfies Schema;

const imagePlanValidator = new Validator(imagePlanSchema);

export function parseImagePlan(value: unknown, context: AgentPlanningContext, models: string[], requiredNames: string[] = []): AgentImagePlan | null {
  // Old saved plans predate the count setting; new model responses still require it in the tool schema.
  if (isRecord(value) && value.count === undefined) value = { ...value, count: 1 };
  if (!imagePlanValidator.validate(value).valid) return null;
  const { title, summary, prompt, referenceNames: names, aspectRatio, size, model, count } = value as AgentImagePlan;
  if (!models.includes(model)) return null;
  const lowerNames = names.map((name) => name.toLocaleLowerCase());
  const available = new Set(context.images.map((image) => image.referenceName.toLocaleLowerCase()));
  const mentions = extractMentionedReferenceNames(prompt).map((name) => name.toLocaleLowerCase());
  if (new Set(lowerNames).size !== names.length || lowerNames.some((name) => !available.has(name))
    || mentions.length !== names.length || mentions.some((name, index) => name !== lowerNames[index])
    || requiredNames.some((name) => !lowerNames.includes(name.toLocaleLowerCase()))) return null;
  return { title: title.trim(), summary: summary.trim(), prompt: prompt.trim(), referenceNames: names, aspectRatio, size, model, count };
}

export function parsePlanningContext(value: unknown, models: string[], videoModel = ''): AgentPlanningContext | null {
  if (value === undefined) return { images: [] };
  if (!isRecord(value) || !Array.isArray(value.images) || value.images.length > 500) return null;
  const images: AgentPlanningContext['images'] = [];
  const names = new Set<string>();
  for (const image of value.images) {
    if (!isRecord(image) || typeof image.referenceName !== 'string' || !referenceNamePattern.test(image.referenceName)
      || typeof image.fileName !== 'string' || image.fileName.length > 255 || names.has(image.referenceName.toLocaleLowerCase())) return null;
    names.add(image.referenceName.toLocaleLowerCase());
    images.push({ referenceName: image.referenceName, fileName: image.fileName });
  }
  const context: AgentPlanningContext = { images };
  for (const kind of ['videos', 'audios'] as const) {
    if (value[kind] === undefined) continue;
    if (!Array.isArray(value[kind]) || images.length + (context.videos?.length ?? 0) + value[kind].length > 500) return null;
    const assets: NonNullable<AgentPlanningContext['videos']> = [];
    for (const asset of value[kind]) {
      if (!isRecord(asset) || typeof asset.referenceName !== 'string' || !referenceNamePattern.test(asset.referenceName)
        || typeof asset.fileName !== 'string' || asset.fileName.length > 255 || names.has(asset.referenceName.toLocaleLowerCase())
        || (asset.durationSeconds !== undefined && (typeof asset.durationSeconds !== 'number' || !Number.isFinite(asset.durationSeconds) || asset.durationSeconds <= 0))) return null;
      names.add(asset.referenceName.toLocaleLowerCase());
      assets.push({ referenceName: asset.referenceName, fileName: asset.fileName,
        ...(typeof asset.durationSeconds === 'number' ? { durationSeconds: asset.durationSeconds } : {}) });
    }
    context[kind] = assets;
  }
  if (value.previousPlan !== undefined) {
    const plan = isRecord(value.previousPlan) && value.previousPlan.kind === 'video'
      ? parseVideoPlan(value.previousPlan, context, videoModel) : parseImagePlan(value.previousPlan, context, models);
    // An old plan can refer to a removed image; omit it instead of breaking ordinary chat.
    if (plan) context.previousPlan = plan;
  }
  return context;
}

