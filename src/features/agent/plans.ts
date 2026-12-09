import { Validator, type Schema } from '@cfworker/json-schema';
import type { AgentImageSetProductInfoRow, AgentImageSetProposal, AgentImagePlan, AgentMarketingVideoProposal, AgentMotionCapturePlan, AgentPlan, AgentProductProfile, AgentStoryboardPlan, ProductEvidence } from '@/lib/workflow-types';
import { parseProductEvidence, parseWebSources } from '@/lib/web-sources';
import type { DoubaoSearchResult } from '@/lib/doubao-search';
import { isTosPublicObjectUrl } from '@/lib/tos-storage';
import { extractMentionedReferenceNames, referenceNamePattern, separatePromptReferenceAliases } from '@/features/image-generation/references';
import { parseVideoPlan } from './video-plans';
import { maxImageCount } from '@/features/image-generation/count';
import { imagePlanAspectRatios, imagePlanSizes, type AgentGenerationSelection } from './generation-settings';
import type { ImageAspectRatio } from '@/features/image-generation/types';
import { replaceMotionCaptureSourceAlias } from './motion-capture-label';
import { agentToolPrompts } from './prompt';
import { parsePendingMarketingVideoProposal } from './marketing-video-proposals';

export { imagePlanAspectRatios, imagePlanSizes } from './generation-settings';
export const maxImageSetPlanItems = 12;

export function productReferenceSignature(names: string[]) {
  return [...new Set(names.map((name) => name.toLowerCase()))].sort().join(',');
}

export type AgentImageRevisionTarget = {
  id: string;
  label: string;
  referenceName: string | null;
  plan: AgentImagePlan;
  skillId?: string;
  latest?: boolean;
};

export type AgentPlanningContext = {
  images: Array<{ referenceName: string; fileName: string; aspectRatio?: ImageAspectRatio }>;
  textNodes?: Array<{ title: string; content: string }>;
  visualAssets?: Array<{ kind: 'image' | 'video'; referenceName: string; fileName: string; mimeType: string; url: string; storageUrl?: string; selected?: boolean }>;
  visualAnalysis?: string;
  visualAnalysisFailed?: true;
  webSearchResults?: DoubaoSearchResult[];
  webSearchStatus?: 'unavailable' | 'no-results';
  productSearchResults?: Array<DoubaoSearchResult & { referenceNames?: string[] }>;
  productSearchArchive?: ProductEvidence[];
  previousProductProfiles?: AgentProductProfile[];
  productProfile?: AgentProductProfile;
  productResearchTarget?: Pick<AgentProductProfile, 'skillId' | 'referenceNames'>;
  productResearchStatus?: 'unavailable' | 'no-sources' | 'verification-unavailable';
  pendingProposal?: AgentImageSetProposal;
  pendingMarketingVideoProposal?: AgentMarketingVideoProposal;
  requiresImageSetConfirmation?: boolean;
  videos?: Array<{ referenceName: string; fileName: string; durationSeconds?: number }>;
  forceVideoDepth?: true;
  audios?: Array<{ referenceName: string; fileName: string; durationSeconds?: number }>;
  previousPlan?: AgentPlan;
  generation?: AgentGenerationSelection;
  generationEnabled?: boolean;
  imageRevisionTargets?: AgentImageRevisionTarget[];
  revisionTargetId?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parseProductInfoRows(value: unknown, availableNames?: Set<string>): AgentImageSetProductInfoRow[] | null {
  const validRow = (row: unknown) => {
    if (!isRecord(row) || typeof row.label !== 'string' || !row.label.trim() || row.label.length > 80
      || !Array.isArray(row.values) || row.values.length > 20
      || !row.values.every((entry) => typeof entry === 'string' && Boolean(entry.trim()) && entry.length <= 500)) return false;
    if (row.referenceNames === undefined) return true;
    return Array.isArray(row.referenceNames) && row.referenceNames.length > 0 && row.referenceNames.length <= 16
      && row.referenceNames.every((name) => typeof name === 'string' && (!availableNames || availableNames.has(name.toLocaleLowerCase())));
  };
  if (!Array.isArray(value) || value.length > 20 || !value.every(validRow)) return null;
  return (value as AgentImageSetProductInfoRow[]).map(({ label, values, referenceNames }) => ({
    label: label.trim(), values: values.map((entry) => entry.trim()),
    ...(referenceNames?.length ? { referenceNames: [...new Set(referenceNames)] } : {}),
  }));
}

/** The model contract and runtime validation use the same JSON Schema. */
export const imagePlanSchema = {
  type: 'object', additionalProperties: false,
  required: ['title', 'summary', 'prompt', 'referenceNames', 'aspectRatio', 'size', 'model', 'count'],
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S', description: agentToolPrompts.imagePlan.title },
    summary: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S', description: agentToolPrompts.imagePlan.summary },
    prompt: { type: 'string', minLength: 1, maxLength: 12_000, pattern: '\\S', description: agentToolPrompts.imagePlan.prompt },
    referenceNames: { type: 'array', items: { type: 'string', pattern: referenceNamePattern.source }, maxItems: 16, description: agentToolPrompts.imagePlan.referenceNames },
    aspectRatio: { type: 'string', enum: imagePlanAspectRatios },
    size: { type: 'string', enum: imagePlanSizes },
    model: { type: 'string', minLength: 1, description: agentToolPrompts.imagePlan.model },
    count: { type: 'integer', minimum: 1, maximum: maxImageCount, description: agentToolPrompts.imagePlan.count },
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
  const normalizedPrompt = separatePromptReferenceAliases(prompt, names, available);
  const mentions = extractMentionedReferenceNames(normalizedPrompt).map((name) => name.toLocaleLowerCase());
  if (new Set(lowerNames).size !== names.length || lowerNames.some((name) => !available.has(name))
    || mentions.length !== names.length || mentions.some((name, index) => name !== lowerNames[index])
    || requiredNames.some((name) => !lowerNames.includes(name.toLocaleLowerCase()))) return null;
  return { title: title.trim(), summary: summary.trim(), prompt: normalizedPrompt.trim(), referenceNames: names, aspectRatio, size, model, count };
}

export function createAgentStoryboardPlanSchema(context: AgentPlanningContext): Schema {
  const available = context.images.map(({ referenceName }) => referenceName);
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'title', 'summary', 'sourceImageName', 'rows', 'columns'],
    properties: {
      kind: { type: 'string', enum: ['storyboard'] },
      title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
      summary: { type: 'string', minLength: 1, maxLength: 1000, pattern: '\\S' },
      sourceImageName: { type: 'string', enum: available, description: agentToolPrompts.storyboardPlan.sourceImageName },
      rows: { type: 'integer', minimum: 1, maximum: 6, description: agentToolPrompts.storyboardPlan.rows },
      columns: { type: 'integer', minimum: 1, maximum: 6, description: agentToolPrompts.storyboardPlan.columns },
    },
  };
}

export function parseAgentStoryboardPlan(value: unknown, context: AgentPlanningContext, requiredNames: string[] = []): AgentStoryboardPlan | null {
  if (!new Validator(createAgentStoryboardPlanSchema(context)).validate(value).valid) return null;
  const plan = value as AgentStoryboardPlan;
  const source = context.images.find(({ referenceName }) => referenceName.toLocaleLowerCase() === plan.sourceImageName.toLocaleLowerCase());
  if (!source) return null;
  const explicitImageNames = requiredNames.filter((name) => context.images.some(({ referenceName }) => referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()));
  if (explicitImageNames.length && !explicitImageNames.some((name) => name.toLocaleLowerCase() === source.referenceName.toLocaleLowerCase())) return null;
  return { ...plan, sourceImageName: source.referenceName, title: plan.title.trim(), summary: plan.summary.trim() };
}

export function createAgentMotionCapturePlanSchema(context: AgentPlanningContext): Schema {
  const available = (context.videos ?? []).map(({ referenceName }) => referenceName);
  return {
    type: 'object', additionalProperties: false,
    required: ['kind', 'title', 'summary', 'sourceVideoName', 'quality', 'contrast', 'invert'],
    properties: {
      kind: { type: 'string', enum: ['motion-capture'] },
      title: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
      summary: { type: 'string', minLength: 1, maxLength: 1000, pattern: '\\S', description: agentToolPrompts.motionCapturePlan.summary },
      sourceVideoName: { type: 'string', enum: available, description: agentToolPrompts.motionCapturePlan.sourceVideoName },
      quality: { type: 'string', enum: ['low', 'medium', 'high'], description: agentToolPrompts.motionCapturePlan.quality },
      contrast: { type: 'number', minimum: 0.5, maximum: 2, description: agentToolPrompts.motionCapturePlan.contrast },
      invert: { type: 'boolean', description: agentToolPrompts.motionCapturePlan.invert },
    },
  };
}

export function parseAgentMotionCapturePlan(value: unknown, context: AgentPlanningContext, requiredNames: string[] = []): AgentMotionCapturePlan | null {
  if (!new Validator(createAgentMotionCapturePlanSchema(context)).validate(value).valid) return null;
  const plan = value as AgentMotionCapturePlan;
  const source = (context.videos ?? []).find(({ referenceName }) => referenceName.toLocaleLowerCase() === plan.sourceVideoName.toLocaleLowerCase());
  if (!source || (source.durationSeconds !== undefined && source.durationSeconds > 60)) return null;
  const explicitVideoNames = requiredNames.filter((name) => context.videos?.some(({ referenceName }) => referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()));
  if (explicitVideoNames.length > 1 || explicitVideoNames.length === 1
    && explicitVideoNames[0].toLocaleLowerCase() !== source.referenceName.toLocaleLowerCase()) return null;
  const fileName = source.fileName.trim();
  return {
    ...plan, sourceVideoName: source.referenceName,
    title: fileName ? `深度捕捉 · ${fileName}`.slice(0, 100) : plan.title.trim(),
    summary: replaceMotionCaptureSourceAlias(plan.summary.trim(), source.referenceName, fileName).slice(0, 1000),
  };
}

export const isAgentStoryboardPlan = (plan: AgentPlan): plan is AgentStoryboardPlan => 'kind' in plan && plan.kind === 'storyboard';
export const isAgentMotionCapturePlan = (plan: AgentPlan): plan is AgentMotionCapturePlan => 'kind' in plan && plan.kind === 'motion-capture';

export function parsePlanningContext(value: unknown, models: string[], videoModel = ''): AgentPlanningContext | null {
  if (value === undefined) return { images: [] };
  if (!isRecord(value) || !Array.isArray(value.images) || value.images.length > 500) return null;
  const images: AgentPlanningContext['images'] = [];
  const names = new Set<string>();
  for (const image of value.images) {
    if (!isRecord(image) || typeof image.referenceName !== 'string' || !referenceNamePattern.test(image.referenceName)
      || typeof image.fileName !== 'string' || image.fileName.length > 255
      || (image.aspectRatio !== undefined && !imagePlanAspectRatios.includes(image.aspectRatio as ImageAspectRatio))
      || names.has(image.referenceName.toLocaleLowerCase())) return null;
    names.add(image.referenceName.toLocaleLowerCase());
    images.push({ referenceName: image.referenceName, fileName: image.fileName,
      ...(typeof image.aspectRatio === 'string' ? { aspectRatio: image.aspectRatio as ImageAspectRatio } : {}) });
  }
  const context: AgentPlanningContext = { images };
  if (Array.isArray(value.previousProductProfiles)) {
    context.previousProductProfiles = value.previousProductProfiles.slice(0, 12).flatMap((profile: unknown) => {
      if (!isRecord(profile) || typeof profile.skillId !== 'string' || profile.skillId.length > 100
        || !Array.isArray(profile.referenceNames) || !profile.referenceNames.length || profile.referenceNames.length > 16
        || !profile.referenceNames.every((name) => typeof name === 'string' && names.has(name.toLocaleLowerCase()))) return [];
      const productInfo = parseProductInfoRows(profile.productInfo, names);
      if (!productInfo) return [];
      return [{ skillId: profile.skillId, referenceNames: profile.referenceNames as string[],
        productInfo, ...(typeof profile.globalStyle === 'string' && profile.globalStyle.trim() && profile.globalStyle.length <= 500
          ? { globalStyle: profile.globalStyle.trim() } : {}),
        productSources: parseWebSources(profile.productSources)
          .filter((source) => !source.referenceNames?.length || source.referenceNames.some((name) => names.has(name.toLocaleLowerCase())))
          .map((source) => ({ ...source, ...(source.referenceNames
            ? { referenceNames: source.referenceNames.filter((name) => names.has(name.toLocaleLowerCase())) } : {}) })),
        productEvidence: parseProductEvidence(profile.productEvidence)
          .filter((evidence) => !evidence.referenceNames?.length || evidence.referenceNames.some((name) => names.has(name.toLocaleLowerCase())))
          .map((evidence) => ({ ...evidence, ...(evidence.referenceNames
            ? { referenceNames: evidence.referenceNames.filter((name) => names.has(name.toLocaleLowerCase())) } : {}) })),
        ...(profile.productResearchStatus === 'unavailable' || profile.productResearchStatus === 'no-sources'
          || profile.productResearchStatus === 'verification-unavailable' ? { productResearchStatus: profile.productResearchStatus } : {}) }];
    });
  }
  if (Array.isArray(value.productSearchArchive)) context.productSearchArchive = parseProductEvidence(value.productSearchArchive);
  if (value.imageRevisionTargets !== undefined) {
    if (!Array.isArray(value.imageRevisionTargets) || value.imageRevisionTargets.length > 40) return null;
    const targets: NonNullable<AgentPlanningContext['imageRevisionTargets']> = [];
    for (const target of value.imageRevisionTargets) {
      if (!isRecord(target) || typeof target.id !== 'string' || target.id.length > 180 || !target.id
        || typeof target.label !== 'string' || !target.label.trim() || target.label.length > 150
        || (target.referenceName !== null && (typeof target.referenceName !== 'string' || !referenceNamePattern.test(target.referenceName)))) return null;
      const plan = parseImagePlan(target.plan, context, models);
      if (plan && !targets.some(({ id }) => id === target.id)) targets.push({
        id: target.id, label: target.label, referenceName: target.referenceName, plan,
        ...(typeof target.skillId === 'string' && target.skillId.length <= 100 ? { skillId: target.skillId } : {}),
        ...(target.latest === true ? { latest: true } : {}),
      });
    }
    context.imageRevisionTargets = targets;
  }
  if (value.textNodes !== undefined) {
    if (!Array.isArray(value.textNodes) || value.textNodes.length > 20) return null;
    const textNodes: NonNullable<AgentPlanningContext['textNodes']> = [];
    for (const node of value.textNodes) {
      if (!isRecord(node) || typeof node.title !== 'string' || node.title.length > 255
        || typeof node.content !== 'string' || node.content.length > 12_000) return null;
      textNodes.push({ title: node.title.trim(), content: node.content.trim() });
    }
    context.textNodes = textNodes;
  }
  if (value.visualAnalysis !== undefined) {
    if (typeof value.visualAnalysis !== 'string' || value.visualAnalysis.length > 30_000) return null;
    context.visualAnalysis = value.visualAnalysis;
  }
  if (value.visualAssets !== undefined) {
    if (!Array.isArray(value.visualAssets) || value.visualAssets.length > 40) return null;
    const visualAssets: NonNullable<AgentPlanningContext['visualAssets']> = [];
    for (const asset of value.visualAssets) {
      const videoMetadata = Array.isArray(value.videos) ? value.videos : [];
      const mediaKind = isRecord(asset) && asset.kind === 'video' ? 'video'
        : isRecord(asset) && asset.kind === 'image' ? 'image'
          : isRecord(asset) && videoMetadata.some((video) => isRecord(video)
            && video.referenceName === asset.referenceName) ? 'video' : 'image';
      if (!isRecord(asset) || typeof asset.referenceName !== 'string' || !referenceNamePattern.test(asset.referenceName)
        || typeof asset.fileName !== 'string' || asset.fileName.length > 255
        || typeof asset.mimeType !== 'string' || !asset.mimeType.startsWith(`${mediaKind}/`)
        || typeof asset.url !== 'string' || asset.url.length > 2048
        || (asset.storageUrl !== undefined && (typeof asset.storageUrl !== 'string' || asset.storageUrl.length > 2048))
        || (asset.selected !== undefined && typeof asset.selected !== 'boolean')) return null;
      try {
        if (!isTosPublicObjectUrl(typeof asset.storageUrl === 'string' ? asset.storageUrl : asset.url, mediaKind)) return null;
      } catch { return null; }
      visualAssets.push({ kind: mediaKind, referenceName: asset.referenceName, fileName: asset.fileName, mimeType: asset.mimeType, url: asset.url,
        ...(typeof asset.storageUrl === 'string' ? { storageUrl: asset.storageUrl } : {}), ...(typeof asset.selected === 'boolean' ? { selected: asset.selected } : {}) });
    }
    context.visualAssets = visualAssets;
  }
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
    const previous = value.previousPlan;
    const plan = isRecord(previous) && previous.kind === 'video' ? parseVideoPlan(previous, context, videoModel)
      : isRecord(previous) && previous.kind === 'storyboard' ? parseAgentStoryboardPlan(previous, context)
        : isRecord(previous) && previous.kind === 'motion-capture' ? parseAgentMotionCapturePlan(previous, context)
          : parseImagePlan(previous, context, models);
    // An old plan can refer to a removed image; omit it instead of breaking ordinary chat.
    if (plan) context.previousPlan = plan;
  }
  if (value.pendingProposal !== undefined) {
    const proposal = value.pendingProposal;
    if (!isRecord(proposal) || typeof proposal.id !== 'string' || typeof proposal.skillId !== 'string' || typeof proposal.title !== 'string'
      || typeof proposal.summary !== 'string' || typeof proposal.globalStyle !== 'string'
      || proposal.status !== 'awaiting_confirmation' || !Array.isArray(proposal.items)
      || proposal.items.length < 1 || proposal.items.length > maxImageSetPlanItems) return null;
    const items: AgentImageSetProposal['items'] = [];
    for (const item of proposal.items) {
      if (!isRecord(item) || typeof item.id !== 'string' || typeof item.slot !== 'string' || typeof item.direction !== 'string') return null;
      const plan = parseImagePlan(item.plan, context, models);
      if (!plan) return null;
      items.push({ id: item.id, slot: item.slot, direction: item.direction, plan });
    }
    let productInfo: AgentImageSetProposal['productInfo'];
    if (proposal.productInfo !== undefined) {
      const info = proposal.productInfo;
      if (Array.isArray(info)) {
        const rows = parseProductInfoRows(info);
        if (!rows) return null;
        productInfo = rows;
      } else if (isRecord(info) && typeof info.product === 'string' && typeof info.category === 'string'
        && Array.isArray(info.sellingPoints) && typeof info.audience === 'string' && Array.isArray(info.usageScenarios)) {
        const legacy = [info.product, info.category, info.audience, ...info.sellingPoints, ...info.usageScenarios];
        if (legacy.some((entry) => typeof entry !== 'string')) return null;
        productInfo = [
          { label: '商品', values: [info.product as string] },
          { label: '类目', values: [info.category as string] },
          { label: '卖点池', values: info.sellingPoints as string[] },
          { label: '服务人群', values: [info.audience as string] },
          { label: '使用场景', values: info.usageScenarios as string[] },
        ].map((row) => ({ ...row, values: row.values.map((entry) => entry.trim()).filter(Boolean) }));
      } else {
        return null;
      }
    }
    const productSources = parseWebSources(proposal.productSources);
    const productEvidence = parseProductEvidence(proposal.productEvidence);
    const productResearchStatus = proposal.productResearchStatus === 'unavailable' || proposal.productResearchStatus === 'no-sources'
      || proposal.productResearchStatus === 'verification-unavailable' ? proposal.productResearchStatus : undefined;
    const productReferenceKeys = Array.isArray(proposal.productReferenceKeys)
      ? [...new Set(proposal.productReferenceKeys.filter((key): key is string => typeof key === 'string' && key.length > 0 && key.length <= 2048))].slice(0, 16)
      : undefined;
    context.pendingProposal = { id: proposal.id, skillId: proposal.skillId, title: proposal.title, summary: proposal.summary, globalStyle: proposal.globalStyle,
      ...(productInfo ? { productInfo } : {}), ...(productSources.length ? { productSources } : {}),
      ...(productEvidence.length ? { productEvidence } : {}), ...(productReferenceKeys?.length ? { productReferenceKeys } : {}),
      ...(productResearchStatus ? { productResearchStatus } : {}),
      status: 'awaiting_confirmation', items };
  }
  if (value.pendingMarketingVideoProposal !== undefined) {
    const proposal = parsePendingMarketingVideoProposal(value.pendingMarketingVideoProposal, context, videoModel, 'marketing-video');
    if (!proposal) return null;
    context.pendingMarketingVideoProposal = proposal;
  }
  return context;
}

