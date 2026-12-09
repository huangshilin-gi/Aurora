import { Validator, type Schema } from '@cfworker/json-schema';
import type { AgentVideoPlan } from '@/lib/workflow-types';
import { extractMentionedReferenceNames, referenceNamePattern, separatePromptReferenceAliases } from '@/features/image-generation/references';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { AgentPlanningContext } from './plans';
import { agentToolPrompts } from './prompt';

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
      summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S', description: agentToolPrompts.videoPlan.summary },
      prompt: { type: 'string', minLength: 1, maxLength: 12_000, pattern: '\\S', description: agentToolPrompts.videoPlan.prompt },
      referenceNames: { type: 'array', maxItems: Math.min(names.length, profile.maxReferences), uniqueItems: true,
        items: { type: 'string', pattern: referenceNamePattern.source, ...(names.length ? { enum: names } : {}) } },
      aspectRatio: { type: 'string', enum: profile.aspectRatios },
      resolution: { type: 'string', enum: profile.resolutions },
      duration: { type: 'integer', minimum: profile.minDuration, maximum: profile.maxDuration, description: agentToolPrompts.videoPlan.duration },
      model: { type: 'string', enum: model ? [model] : [] },
      ...(selection ? {
        aspectRatio: { type: 'string', enum: [selection.aspectRatio] },
        resolution: { type: 'string', enum: [selection.resolution] },
        model: { type: 'string', enum: [selection.model] },
      } : {}),
      useDepth: context.forceVideoDepth ? { type: 'boolean', enum: [true], description: agentToolPrompts.videoPlan.useDepth }
        : { type: 'boolean', description: agentToolPrompts.videoPlan.useDepth },
      sourceVideoName: videos.length ? { type: ['string', 'null'], enum: [...videos, null], description: agentToolPrompts.videoPlan.sourceVideoName } : { type: 'null' },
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
