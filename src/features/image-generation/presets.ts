export const imagePresets = [
  { id: 'scene-top-view', label: '场景俯视图' },
  { id: 'continuous-storyboard', label: '连续分镜图' },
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
  { id: 'face-three-view', label: '面部三视图' },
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
  [multiAngleGridPresetId]: multiAngleGridPresetLabel,
  [characterThreeViewPresetId]: characterThreeViewPresetLabel,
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

export function withImagePresetTag(
  value: string,
  presetId: ImagePresetId | undefined
): string {
  const label = getImagePresetLabel(presetId)
  if (!label) return value
  const prompt = removeImagePresetTag(value).trimStart()
  return `${label}${prompt ? ` ${prompt}` : ' '}`
}

export function getPresetReferencePrompt(
  value: string,
  presetId: ImagePresetId | undefined
): string {
  if (!isPromptSkillPreset(presetId)) return value.trim()
  return removeImagePresetTag(value).trim()
}

export function removeImagePresetTag(value: string): string {
  const trimmed = value.trimStart()
  const label = Object.values(promptSkillPresetLabels).find((candidate) =>
    trimmed.startsWith(candidate)
  )
  return label ? trimmed.slice(label.length).trimStart() : value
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
