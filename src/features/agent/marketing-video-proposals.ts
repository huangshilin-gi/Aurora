import { Validator, type Schema } from '@cfworker/json-schema';
import { randomUUID } from 'node:crypto';
import type { AgentMarketingVideoProposal, AgentMarketingVideoProposalDraft } from '@/lib/workflow-types';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { AgentPlanningContext } from './plans';
import { createVideoPlanSchema, parseVideoPlan } from './video-plans';

export function createMarketingVideoProposalSchema(context: AgentPlanningContext, videoModel: string): Schema {
  const maxDuration = getVideoModelProfile(videoModel).maxDuration;
  const availableReferences = [...context.images, ...(context.videos ?? []), ...(context.audios ?? [])]
    .map(({ referenceName }) => referenceName);
  const text = (maxLength: number): Schema => ({ type: 'string', minLength: 1, maxLength, pattern: '\\S' });
  return {
    type: 'object',
    additionalProperties: false,
    required: ['title', 'objective', 'format', 'platform', 'market', 'audience', 'keySellingPoints', 'callToAction', 'continuityNotes', 'summary', 'shots', 'videoPlan'],
    properties: {
      title: text(100),
      objective: text(300),
      format: text(100),
      platform: text(100),
      market: text(100),
      audience: text(300),
      keySellingPoints: {
        type: 'array', maxItems: 10,
        items: { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S' },
      },
      callToAction: text(300),
      continuityNotes: { type: 'string', maxLength: 1000 },
      summary: text(2000),
      shots: {
        type: 'array', minItems: 1, maxItems: 12,
        items: {
          type: 'object', additionalProperties: false,
          required: ['durationSeconds', 'visual', 'camera', 'productAction', 'dialogue', 'onScreenText', 'sound', 'sourceNames'],
          properties: {
            durationSeconds: { type: 'integer', minimum: 1, maximum: maxDuration },
            visual: text(800),
            camera: text(500),
            productAction: text(500),
            dialogue: { type: 'string', maxLength: 800 },
            onScreenText: { type: 'string', maxLength: 300 },
            sound: { type: 'string', maxLength: 500 },
            sourceNames: {
              type: 'array', maxItems: Math.min(16, availableReferences.length), uniqueItems: true,
              items: { type: 'string', ...(availableReferences.length ? { enum: availableReferences } : {}) },
            },
          },
        },
      },
      videoPlan: createVideoPlanSchema(context, videoModel),
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseMarketingVideoProposalDraft(
  value: unknown,
  context: AgentPlanningContext,
  videoModel: string,
  requiredNames: string[] = [],
): AgentMarketingVideoProposalDraft | null {
  if (!new Validator(createMarketingVideoProposalSchema(context, videoModel)).validate(value).valid || !isRecord(value)) return null;

  const videoPlan = parseVideoPlan(value.videoPlan, context, videoModel, requiredNames);
  if (!videoPlan || !Array.isArray(value.shots)) return null;
  const shots = value.shots as AgentMarketingVideoProposalDraft['shots'];
  if (shots.reduce((duration, shot) => duration + shot.durationSeconds, 0) !== videoPlan.duration) return null;
  const planReferences = new Set(videoPlan.referenceNames.map((name) => name.toLocaleLowerCase()));
  if (shots.some((shot) => shot.sourceNames.some((name) => !planReferences.has(name.toLocaleLowerCase())))) return null;

  return {
    title: (value.title as string).trim(),
    objective: (value.objective as string).trim(),
    format: (value.format as string).trim(),
    platform: (value.platform as string).trim(),
    market: (value.market as string).trim(),
    audience: (value.audience as string).trim(),
    keySellingPoints: (value.keySellingPoints as string[]).map((point) => point.trim()),
    callToAction: (value.callToAction as string).trim(),
    continuityNotes: (value.continuityNotes as string).trim(),
    summary: (value.summary as string).trim(),
    shots: shots.map((shot) => ({ ...shot, visual: shot.visual.trim(), camera: shot.camera.trim(),
      productAction: shot.productAction.trim(), dialogue: shot.dialogue.trim(), onScreenText: shot.onScreenText.trim(), sound: shot.sound.trim() })),
    videoPlan,
  };
}

export function createMarketingVideoProposal(
  draft: AgentMarketingVideoProposalDraft,
  skillId: string,
): AgentMarketingVideoProposal {
  return { ...draft, id: randomUUID(), skillId, status: 'awaiting_confirmation' };
}

export function parsePendingMarketingVideoProposal(
  value: unknown,
  context: AgentPlanningContext,
  videoModel: string,
  expectedSkillId: string,
): AgentMarketingVideoProposal | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || value.id.length > 100
    || value.skillId !== expectedSkillId || value.status !== 'awaiting_confirmation') return null;
  const { id, skillId, status: _status, ...draftValue } = value;
  const draft = parseMarketingVideoProposalDraft(draftValue, context, videoModel);
  return draft ? { ...draft, id, skillId: expectedSkillId, status: 'awaiting_confirmation' } : null;
}

