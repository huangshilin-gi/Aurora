import type { AgentImageSelection } from './generation-settings';
import { imagePlanAspectRatios, imagePlanSizes } from './generation-settings';
import type { AgentImageOutputProfile, AgentSkill } from './skill-registry';
import type { ImageAspectRatio, ImageModelOption, ImageResolution } from '@/features/image-generation/types';

type ImageOutputInput = {
  userPrompt: string;
  itemDescription: string;
  model: string;
  aspectRatio: string;
  size: string;
  referenceNames: string[];
  sourceImages: Array<{ referenceName: string; aspectRatio?: ImageAspectRatio }>;
  selection?: AgentImageSelection;
  skill?: AgentSkill;
  models: string[];
  modelOptions: ImageModelOption[];
  preferredModel: string;
};

export type ResolvedImageOutput = {
  model: string;
  aspectRatio: ImageAspectRatio;
  size: ImageResolution;
};

const resolutionOrder: ImageResolution[] = ['1K', '2K', '4K'];

export function closestImageAspectRatio(width: number, height: number): ImageAspectRatio | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined;
  const ratio = width / height;
  return imagePlanAspectRatios.reduce((closest, candidate) =>
    aspectDistance(candidate, ratio) < aspectDistance(closest, ratio) ? candidate : closest, imagePlanAspectRatios[0]) as ImageAspectRatio;
}

export function resolveImageOutput(input: ImageOutputInput): ResolvedImageOutput {
  const selection = input.selection;
  const profile = matchOutputProfile(input.skill?.imageOutputProfiles, input.userPrompt, input.itemDescription);
  const requestedRatio = selection?.aspectRatioMode === 'manual'
    ? selection.aspectRatio
    : inferAspectRatio(input, profile);
  const requestedSize = selection?.sizeMode === 'manual'
    ? selection.size
    : inferResolution(input.userPrompt, profile, input.size);
  const requestedModel = selection?.modelMode === 'manual' ? selection.model : undefined;
  const hasReferences = input.referenceNames.length > 0;
  const selectedModel = selectImageModel(input.models, input.modelOptions, requestedModel,
    input.preferredModel || input.model, requestedRatio, requestedSize, hasReferences);
  const capabilities = input.modelOptions.find(({ value }) => value === selectedModel)?.capabilities;
  const supportedRatios = capabilities?.aspectRatios.length ? capabilities.aspectRatios : imagePlanAspectRatios as ImageAspectRatio[];
  const supportedSizes = capabilities?.resolutions.length ? capabilities.resolutions : imagePlanSizes as ImageResolution[];

  return {
    model: selectedModel,
    aspectRatio: supportedRatios.includes(requestedRatio) ? requestedRatio : closestSupportedRatio(requestedRatio, supportedRatios),
    size: supportedSizes.includes(requestedSize) ? requestedSize : closestSupportedResolution(requestedSize, supportedSizes),
  };
}

function inferAspectRatio(input: ImageOutputInput, profile: AgentImageOutputProfile | undefined): ImageAspectRatio {
  const requestedRatios = findAspectRatioMentions(input.userPrompt);
  if (requestedRatios.length === 1) return requestedRatios[0];

  if (profile && requestedRatios.length > 1) {
    const itemRatio = findProfileRatioInPrompt(input.userPrompt, profile);
    if (itemRatio) return itemRatio;
  }

  if (profile?.aspectRatio && profile.aspectRatio !== 'preserve-source') return profile.aspectRatio;
  if (profile?.aspectRatio === 'preserve-source') {
    const referencedImages = input.sourceImages.filter(({ referenceName }) =>
      input.referenceNames.some((name) => name.toLocaleLowerCase() === referenceName.toLocaleLowerCase()));
    const sourceRatio = referencedImages.find(({ aspectRatio }) => aspectRatio)?.aspectRatio;
    if (sourceRatio) return sourceRatio;
  }

  return imagePlanAspectRatios.includes(input.aspectRatio as ImageAspectRatio) ? input.aspectRatio as ImageAspectRatio : '4:3';
}

function inferResolution(userPrompt: string, profile: AgentImageOutputProfile | undefined, plannedSize: string): ImageResolution {
  const explicitSizes = findExplicitImageSizes(userPrompt);
  if (explicitSizes.length === 1) return explicitSizes[0];
  if (profile && explicitSizes.length > 1) {
    const itemSize = findProfileSizeInPrompt(userPrompt, profile);
    if (itemSize) return itemSize;
  }
  if (/印刷|出版|大幅|超高清|超高分辨率|细节特写/u.test(userPrompt)) return '4K';
  if (/预览|草图|低清|快速出图/u.test(userPrompt)) return '1K';
  if (profile) return profile.size;
  return imagePlanSizes.includes(plannedSize as ImageResolution) ? plannedSize as ImageResolution : '2K';
}

function findExplicitImageSizes(text: string): ImageResolution[] {
  const sizes = [...text.matchAll(/(?:^|\D)(1(?:\.5)?|2|3|4)\s*k(?:\D|$)/giu)].map(([, value]) =>
    value === '1.5' ? '2K' : value === '3' ? '4K' : `${value}K` as ImageResolution);
  return [...new Set(sizes)];
}

function findProfileSizeInPrompt(userPrompt: string, profile: AgentImageOutputProfile): ImageResolution | undefined {
  const clauses = userPrompt.split(/[，,。；;\n]/u);
  for (const clause of clauses) {
    if (!profile.keywords.some((keyword) => normalizeText(clause).includes(normalizeText(keyword)))) continue;
    const size = findExplicitImageSizes(clause)[0];
    if (size) return size;
  }
  return undefined;
}

function matchOutputProfile(profiles: AgentImageOutputProfile[] | undefined, userPrompt: string, itemDescription: string) {
  if (!profiles?.length) return undefined;
  const findMatch = (text: string) => {
    const normalized = normalizeText(text);
    return profiles.filter(({ fallback, keywords }) => !fallback
      && keywords.some((keyword) => normalized.includes(normalizeText(keyword))))
      .sort((left, right) => longestMatch(right, normalized) - longestMatch(left, normalized))[0];
  };
  return findMatch(itemDescription) ?? findMatch(userPrompt) ?? profiles.find(({ fallback }) => fallback);
}

function longestMatch(profile: AgentImageOutputProfile, text: string) {
  return profile.keywords.reduce((length, keyword) =>
    text.includes(normalizeText(keyword)) ? Math.max(length, normalizeText(keyword).length) : length, 0);
}

function findAspectRatioMentions(text: string): ImageAspectRatio[] {
  const normalized = normalizeText(text);
  return imagePlanAspectRatios.filter((ratio) => normalized.includes(ratio)) as ImageAspectRatio[];
}

function findProfileRatioInPrompt(userPrompt: string, profile: AgentImageOutputProfile): ImageAspectRatio | undefined {
  const clauses = userPrompt.split(/[，,。；;\n]/u);
  for (const clause of clauses) {
    if (!profile.keywords.some((keyword) => normalizeText(clause).includes(normalizeText(keyword)))) continue;
    const ratio = findAspectRatioMentions(clause)[0];
    if (ratio) return ratio;
  }
  return undefined;
}

function selectImageModel(models: string[], modelOptions: ImageModelOption[], requestedModel: string | undefined,
  preferredModel: string, aspectRatio: ImageAspectRatio, size: ImageResolution, hasReferences: boolean) {
  if (requestedModel && models.includes(requestedModel)) return requestedModel;
  const availableOptions = modelOptions.filter(({ value }) => models.includes(value));
  if (!availableOptions.length) return models.includes(preferredModel) ? preferredModel : models[0] ?? '';

  const supportsRequiredOutput = (model: ImageModelOption) => {
    const capabilities = model.capabilities;
    return (!hasReferences || capabilities?.referenceImages !== false)
      && (!capabilities || capabilities.aspectRatios.includes(aspectRatio))
      && (!capabilities || capabilities.resolutions.includes(size));
  };
  const compatible = availableOptions.filter(supportsRequiredOutput);
  if (compatible.length) return compatible.find(({ value }) => value === preferredModel)?.value ?? compatible[0].value;
  const sortedByCapability = [...availableOptions].sort((left, right) =>
    capabilityScore(right, aspectRatio, size, hasReferences) - capabilityScore(left, aspectRatio, size, hasReferences));
  const bestScore = capabilityScore(sortedByCapability[0], aspectRatio, size, hasReferences);
  const preferred = sortedByCapability.find(({ value }) => value === preferredModel);
  return preferred && capabilityScore(preferred, aspectRatio, size, hasReferences) === bestScore
    ? preferred.value : sortedByCapability[0].value;
}

function capabilityScore(model: ImageModelOption, aspectRatio: ImageAspectRatio, size: ImageResolution, hasReferences: boolean) {
  const capabilities = model.capabilities;
  if (!capabilities) return 1;
  return Number(capabilities.aspectRatios.includes(aspectRatio)) * 4
    + Number(capabilities.resolutions.includes(size)) * 2
    + Number(!hasReferences || capabilities.referenceImages);
}

function closestSupportedRatio(target: ImageAspectRatio, supported: readonly ImageAspectRatio[]): ImageAspectRatio {
  if (!supported.length) return target;
  return supported.reduce((closest, candidate) => aspectDistance(candidate, ratioValue(target)) < aspectDistance(closest, ratioValue(target))
    ? candidate : closest, supported[0]);
}

function closestSupportedResolution(target: ImageResolution, supported: readonly ImageResolution[]): ImageResolution {
  if (!supported.length) return target;
  return supported.reduce((closest, candidate) => Math.abs(resolutionOrder.indexOf(candidate) - resolutionOrder.indexOf(target))
    < Math.abs(resolutionOrder.indexOf(closest) - resolutionOrder.indexOf(target)) ? candidate : closest, supported[0]);
}

function aspectDistance(candidate: string, target: number) {
  return Math.abs(Math.log(ratioValue(candidate) / target));
}

function ratioValue(ratio: string) {
  const [width, height] = ratio.split(':').map(Number);
  return width / height;
}

function normalizeText(text: string) {
  return text.toLocaleLowerCase().replaceAll('：', ':').replaceAll(/\s+/gu, '');
}
