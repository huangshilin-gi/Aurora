import { Validator, type Schema } from '@cfworker/json-schema';
import type { AgentVideoPlan } from '@/lib/workflow-types';
import { extractMentionedReferenceNames, referenceNamePattern, separatePromptReferenceAliases } from '@/features/image-generation/references';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { AgentPlanningContext } from './plans';

export function createVideoPlanSchema(context: AgentPlanningContext, model: string): Schema {
  const profile = getVideoModelProfile(model);
  const selection = context.generation?.kind === 'video' ? context.generation : undefined;
  const names = [...context.images, ...(context.videos ?? []), ...(context.audios ?? [])].map((asset) => asset.referenceName);
  const videos = (context.videos ?? []).map((asset) => asset.referenceName);
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'title', 'summary', 'prompt', 'referenceNames', 'aspectRatio', 'resolution', 'duration', 'model', 'useDepth', 'sourceVideoName'],
    properties: {
      kind: { type: 'string', enum: ['video'] },
      title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
      summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S', description: '中文简要说明素材连线、深度处理和视频参数，并说明提交方案后会自动执行。不要声称生成已完成' },
      prompt: { type: 'string', minLength: 1, maxLength: 12_000, pattern: '\\S', description: '完整视频提示词。人物、背景可以仅用文字描述。引用原素材名称；深度替换由程序执行' },
      referenceNames: { type: 'array', maxItems: Math.min(names.length, profile.maxReferences), uniqueItems: true,
        items: { type: 'string', pattern: referenceNamePattern.source, ...(names.length ? { enum: names } : {}) } },
      aspectRatio: { type: 'string', enum: profile.aspectRatios },
      resolution: { type: 'string', enum: profile.resolutions },
      duration: { type: 'integer', minimum: profile.minDuration, maximum: profile.maxDuration, description: '视频输出时长（秒）。按当前技能和用户需求在模型支持范围内规划。' },
      model: { type: 'string', enum: model ? [model] : [] },
      ...(selection ? {
        aspectRatio: { type: 'string', enum: [selection.aspectRatio] },
        resolution: { type: 'string', enum: [selection.resolution] },
        model: { type: 'string', enum: [selection.model] },
      } : {}),
      useDepth: { type: 'boolean', description: '意图为深度捕捉、深度视频、视频复刻、保留人物动作等复刻参考视频时为 true；明确不要深度时为 false' },
      sourceVideoName: videos.length ? { type: ['string', 'null'], enum: [...videos, null], description: '主要参考视频；无视频时 null。多个视频用途不明先追问' } : { type: 'null' },
    },
  };
}

export function parseVideoPlan(value: unknown, context: AgentPlanningContext, model: string, requiredNames: string[] = []): AgentVideoPlan | null {
  if (!model || !new Validator(createVideoPlanSchema(context, model)).validate(value).valid) return null;
  const plan = value as AgentVideoPlan;
  const lower = plan.referenceNames.map((name) => name.toLocaleLowerCase());
  const available = new Set([...context.images, ...(context.videos ?? []), ...(context.audios ?? [])].map(({ referenceName }) => referenceName.toLocaleLowerCase()));
  const prompt = separatePromptReferenceAliases(plan.prompt, plan.referenceNames, available);
  const mentions = extractMentionedReferenceNames(prompt).map((name) => name.toLocaleLowerCase());
  const selectedVideos = (context.videos ?? []).filter((asset) => lower.includes(asset.referenceName.toLocaleLowerCase()));
  if (mentions.length !== lower.length || mentions.some((name, index) => name !== lower[index])
    || new Set(lower).size !== lower.length || requiredNames.some((name) => !lower.includes(name.toLocaleLowerCase()))) return null;
  const source = selectedVideos.find((asset) => asset.referenceName === plan.sourceVideoName);
  if ((plan.sourceVideoName !== null && !source) || (selectedVideos.length > 0 && !source) || (plan.useDepth && !source)) return null;
  if (plan.useDepth && source?.durationSeconds && source.durationSeconds > 60) return null;
  const profile = getVideoModelProfile(model);
  if ((profile.maxImages !== undefined && context.images.filter((asset) => lower.includes(asset.referenceName.toLocaleLowerCase())).length > profile.maxImages)
    || (profile.maxVideos !== undefined && selectedVideos.length > profile.maxVideos)
    || (profile.maxAudios !== undefined && (context.audios ?? []).filter((asset) => lower.includes(asset.referenceName.toLocaleLowerCase())).length > profile.maxAudios)) return null;
  return { ...plan, title: plan.title.trim(), summary: plan.summary.trim(), prompt: prompt.trim() };
}

export const isVideoPlan = (plan: import('@/lib/workflow-types').AgentPlan): plan is AgentVideoPlan => 'kind' in plan && plan.kind === 'video';
