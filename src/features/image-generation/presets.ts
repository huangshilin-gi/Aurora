export const sceneTopViewPresetId = 'scene-top-view' as const
const sceneTopViewPresetLabel = '场景俯视图'
export const continuousStoryboardPresetId = 'continuous-storyboard' as const
const continuousStoryboardPresetLabel = '连续分镜图'
export const faceThreeViewPresetId = 'face-three-view' as const
export const faceThreeViewPresetLabel = '面部三视图'

export const imagePresets = [
  {
    id: sceneTopViewPresetId,
    label: sceneTopViewPresetLabel,
    previewImage: 'https://t12.tos-cn-beijing.volces.com/create-img/c1.png'
  },
  {
    id: continuousStoryboardPresetId,
    label: continuousStoryboardPresetLabel,
    previewImage: 'https://t12.tos-cn-beijing.volces.com/create-img/c3.png'
  },
  {
    id: 'multi-angle-grid',
    label: '多机位九宫格',
    previewImage: 'https://t12.tos-cn-beijing.volces.com/create-img/c2.png'
  },
  {
    id: 'character-three-view',
    label: '人物三视图',
    previewImage: 'https://t12.tos-cn-beijing.volces.com/create-img/c4.png'
  },
  {
    id: faceThreeViewPresetId,
    label: faceThreeViewPresetLabel,
    previewImage: 'https://t12.tos-cn-beijing.volces.com/create-img/c5.png'
  },
  {
    id: 'product-three-view',
    label: '产品三视图',
    previewImage: 'https://t12.tos-cn-beijing.volces.com/create-img/c6.png'
  }
] as const

export type ImagePresetId = (typeof imagePresets)[number]['id']

export const multiAngleGridPresetId = 'multi-angle-grid' as const
export const multiAngleGridPresetLabel = '多机位九宫格'
export const characterThreeViewPresetId = 'character-three-view' as const
export const characterThreeViewPresetLabel = '人物三视图'
export const productThreeViewPresetId = 'product-three-view' as const
export const productThreeViewPresetLabel = '产品三视图'

const promptSkillPresetLabels = {
  [sceneTopViewPresetId]: sceneTopViewPresetLabel,
  [continuousStoryboardPresetId]: continuousStoryboardPresetLabel,
  [multiAngleGridPresetId]: multiAngleGridPresetLabel,
  [characterThreeViewPresetId]: characterThreeViewPresetLabel,
  [faceThreeViewPresetId]: faceThreeViewPresetLabel,
  [productThreeViewPresetId]: productThreeViewPresetLabel
} satisfies Partial<Record<ImagePresetId, string>>

export type PromptSkillPresetId = keyof typeof promptSkillPresetLabels

export function isPromptSkillPreset(
  presetId: string | undefined
): presetId is PromptSkillPresetId {
  return Boolean(presetId && presetId in promptSkillPresetLabels)
}

export function getImagePresetLabel(
  presetId: string | undefined
): string | undefined {
  return isPromptSkillPreset(presetId)
    ? promptSkillPresetLabels[presetId]
    : undefined
}

export function getFixedImagePresetAspectRatio(
  presetId: ImagePresetId | undefined
) {
  return presetId === multiAngleGridPresetId ||
    presetId === characterThreeViewPresetId ||
    presetId === faceThreeViewPresetId ||
    presetId === productThreeViewPresetId
    ? '16:9'
    : undefined
}

export function withImagePresetTag(
  value: string,
  presetId: ImagePresetId | undefined
): string {
  const label = getImagePresetLabel(presetId)
  if (!label) return value
  const prompt = removeImagePresetTag(value)
  return `${label}${prompt ? ` ${prompt}` : ' '}`
}

export function getPresetReferencePrompt(
  value: string,
  presetId: ImagePresetId | undefined
): string {
  if (!isPromptSkillPreset(presetId)) return value.trim()
  return removeImagePresetTag(value)
}

export function removeImagePresetTag(value: string): string {
  const leadingWhitespaceLength = value.length - value.trimStart().length
  const trimmed = value.slice(leadingWhitespaceLength)
  const label = Object.values(promptSkillPresetLabels).find((candidate) =>
    trimmed.startsWith(candidate)
  )
  if (!label) return value
  const prompt = value.slice(leadingWhitespaceLength + label.length)
  return prompt.startsWith(' ') ? prompt.slice(1) : prompt
}

export function updatePromptForImagePreset(
  value: string,
  previousId: ImagePresetId | undefined,
  nextId: ImagePresetId | undefined
): string {
  if (isPromptSkillPreset(nextId)) return withImagePresetTag(value, nextId)
  if (isPromptSkillPreset(previousId))
    return getPresetReferencePrompt(value, previousId)
  return value
}
