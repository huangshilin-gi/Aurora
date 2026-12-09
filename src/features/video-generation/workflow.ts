import type {
  AgentGenerationResult,
  VideoNodeConfig,
  WorkflowEdge,
  WorkflowMediaAsset,
  WorkflowNode
} from '@/lib/workflow-types'
import { defaultVideoNodeConfig } from '@/components/canvas/node-palette'
import { extractMentionedReferenceNames } from '@/features/image-generation/references'
import type { PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor'
import { getVideoModelProfile } from './models'
import { getMediaDurationSeconds, getVideoReferences } from './references'
import type { PublicVideoProviderConfig, VideoTask } from './types'
import { withUploadedReferenceMentions } from '@/features/node-references/references'
import { fetchWithPointsUpdate, pointsChangedEvent } from '@/features/points/balance'
import { getLinkedPromptText, syncLinkedPrompt } from '@/lib/workflow-prompts'
import { assertVideoGenerationEnabled } from './availability'
import { createAndUploadVideoPoster } from '@/features/video/upload-media'

export type VideoFlow = {
  getNodes: () => WorkflowNode[]
  getEdges: () => WorkflowEdge[]
  updateNodeData: (id: string, data: Partial<WorkflowNode['data']>) => void
}

export const getVideoNodeConfig = (node: WorkflowNode): VideoNodeConfig => ({
  ...defaultVideoNodeConfig,
  ...node.data.videoConfig
})

/** Capture the depth source and settings, excluding its output that will be produced after confirmation. */
export function videoWorkflowSignature(
  id: string,
  nodes: WorkflowNode[],
  edges: WorkflowEdge[]
): string {
  const node = nodes.find(
    (item) => item.id === id && item.data.kind === 'video'
  )
  if (!node) return ''
  const direct = edges
    .filter((edge) => edge.target === id)
    .map((edge) => edge.source)
    .sort()
  const sourceIds = new Set(direct)
  const linkedPrompts = new Set(nodes.filter((item) => direct.includes(item.id) && item.data.kind === 'prompt').map((item) => item.id))
  edges.filter((edge) => linkedPrompts.has(edge.target)).forEach((edge) => sourceIds.add(edge.source))
  const motions = nodes.filter(
    (item) => direct.includes(item.id) && item.data.kind === 'motion'
  )
  motions.forEach((motion) =>
    edges
      .filter((edge) => edge.target === motion.id)
      .forEach((edge) => sourceIds.add(edge.source))
  )
  const manualReferenceAssets = (node.data.referenceAssets ?? [])
    .filter((asset) => !asset.sourceNodeId)
    .map((asset) => ({
      id: asset.id,
      referenceName: asset.referenceName,
      media: {
        name: asset.media.name,
        kind: asset.media.kind,
        mimeType: asset.media.mimeType,
        url: asset.media.storageUrl || asset.media.url,
        status: asset.media.uploadStatus
      }
    }))
    .sort((left, right) => left.id.localeCompare(right.id))
  return JSON.stringify({
    prompt: syncLinkedPrompt(node.data.body, node.data.linkedPromptSnapshot ?? '', getLinkedPromptText(id, nodes, edges)),
    config: getVideoNodeConfig(node),
    referenceAssets: manualReferenceAssets,
    direct,
    sources: nodes
      .filter((item) => sourceIds.has(item.id))
      .map((item) => ({
        id: item.id,
        kind: item.data.kind,
        name: item.data.referenceName,
        ...(item.data.kind === 'motion'
          ? {
              config: item.data.motionCaptureConfig,
              source: item.data.motionCaptureSourceNodeId,
              inputs: edges
                .filter((edge) => edge.target === item.id)
                .map((edge) => edge.source)
                .sort()
            }
          : {
              media: item.data.media
                ? {
                    name: item.data.media.name,
                    kind: item.data.media.kind,
                    mimeType: item.data.media.mimeType,
                    url: item.data.media.storageUrl || item.data.media.url,
                    status: item.data.media.uploadStatus
                  }
                : undefined,
              frames: item.data.storyboardFrames
            })
      }))
      .sort((a, b) => a.id.localeCompare(b.id))
  })
}

export function selectVideoReferences(
  prompt: string,
  candidates: PromptReferenceCandidate[],
  model: string
) {
  const names = extractMentionedReferenceNames(prompt)
  const profile = getVideoModelProfile(model)
  if (names.length > profile.maxReferences)
    throw new Error(`一次最多引用 ${profile.maxReferences} 个素材。`)
  const selected = names.map((name) => {
    const matches = candidates.filter(
      (candidate) =>
        candidate.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()
    )
    if (matches.length > 1)
      throw new Error(`@${name} 对应多个素材，请修改为唯一引用名。`)
    if (!matches[0]?.canReference)
      throw new Error(
        `找不到可用的 @${name}，请检查上传状态、素材、深度处理结果和连线。`
      )
    return matches[0]
  })
  for (const [kind, max] of [
    ['image', profile.maxImages],
    ['video', profile.maxVideos],
    ['audio', profile.maxAudios]
  ] as const) {
    if (
      max !== undefined &&
      selected.filter((asset) => asset.mediaKind === kind).length > max
    )
      throw new Error(
        `${model} 最多引用 ${max} 个${kind === 'image' ? '图片' : kind === 'video' ? '视频' : '音频'}素材。`
      )
  }
  return selected
}

const active = new Set<string>()
export const isVideoNodeRunning = (id: string) => active.has(id)

async function finishVideo(
  id: string,
  task: VideoTask,
  flow: VideoFlow,
  signal: AbortSignal
) {
  if (!task.videoUrl) throw new Error('任务已完成，但未返回可播放的视频地址。')
  const current = flow.getNodes().find((node) => node.id === id)
  if (!current) throw new Error('视频节点已被移除。')
  const raw: WorkflowMediaAsset = {
    name: `generated-video-${task.id.replace(/[^\w-]/g, '-').slice(0, 80)}.mp4`,
    kind: 'video',
    mimeType: 'video/mp4',
    url: task.videoUrl,
    storageUrl: task.videoUrl
  }
  signal.throwIfAborted()
  const media = { ...raw, durationSeconds: current.data.videoConfig?.duration }
  flow.updateNodeData(id, {
    media,
    generationId: crypto.randomUUID(),
    generatedAt: Date.now(),
    videoPointsSpent: task.pointsSpent,
    videoGenerationStatus: 'succeeded',
    videoGenerationStage: undefined,
    videoError: undefined
  })
  void createAndUploadVideoPoster(media.url, media.name, signal).then((poster) => {
    if (!poster || signal.aborted) return
    const latest = flow.getNodes().find((node) => node.id === id)
    if (latest?.data.media?.url !== media.url) return
    flow.updateNodeData(id, { media: { ...latest.data.media, ...poster } })
  }).catch(() => {})
  return { outputs: [{ nodeId: id, title: current.data.title, media }], pointsSpent: task.pointsSpent } satisfies AgentGenerationResult
}

async function pollVideo(
  id: string,
  taskId: string,
  flow: VideoFlow,
  signal: AbortSignal,
  settleOnly = false,
) {
  let failures = 0
  while (flow.getNodes().some((node) => node.id === id)) {
    signal.throwIfAborted()
    let task: VideoTask
    try {
      const response = await fetch(
        `/api/video/tasks/${encodeURIComponent(taskId)}`,
        { cache: 'no-store', signal }
      )
      const payload = (await response.json()) as {
        task?: VideoTask
        error?: string
      }
      if (!response.ok || !payload.task)
        throw new Error(payload.error || '无法查询视频任务。')
      task = payload.task
      failures = 0
    } catch (error) {
      if (signal.aborted || ++failures >= 3) throw error
      await delay(signal)
      continue
    }
    if (task.status === 'succeeded' || task.status === 'failed') {
      signal.throwIfAborted()
      if (task.pointsSpent !== undefined && typeof window !== 'undefined') window.dispatchEvent(new Event(pointsChangedEvent))
      if (settleOnly) {
        const node = flow.getNodes().find((item) => item.id === id)
        if (node?.data.videoGenerationStatus === 'cancelled' && node.data.videoTaskId === taskId) {
          flow.updateNodeData(id, { videoTaskId: undefined, videoPointsSpent: task.pointsSpent })
        }
        return
      }
      if (task.status === 'failed') throw new Error(task.error || '视频生成失败，请检查素材和提示词。')
      return finishVideo(id, task, flow, signal)
    }
    await delay(signal)
  }
}

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new DOMException('已停止等待', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 3000)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
}

export async function resumeVideoNode(
  id: string,
  flow: VideoFlow,
  signal: AbortSignal
) {
  const node = flow.getNodes().find((item) => item.id === id)
  if (active.has(id) || !node?.data.videoTaskId) return
  const settleOnly = node.data.videoGenerationStatus === 'cancelled'
  active.add(id)
  try {
    await pollVideo(id, node.data.videoTaskId, flow, signal, settleOnly)
  } catch (error) {
    if (!signal.aborted && !settleOnly)
      flow.updateNodeData(id, {
        videoGenerationStatus: 'failed',
        videoError:
          error instanceof Error ? error.message : '视频任务查询失败。'
      })
  } finally {
    active.delete(id)
  }
}

/** Called by the manual toolbar and the Agent only in response to an explicit generation action. */
export async function runVideoNodeGeneration(
  id: string,
  flow: VideoFlow,
  options: {
    config?: VideoNodeConfig
    signal?: AbortSignal
    beforeSubmit?: () => Promise<void>
    onTaskCreated?: () => Promise<void>
    waitForCompletion?: boolean
    wasStopped?: () => boolean
  } = {}
) {
  const signal = options.signal ?? new AbortController().signal
  signal.throwIfAborted()
  const node = flow
    .getNodes()
    .find((item) => item.id === id && item.data.kind === 'video')
  if (!node) throw new Error('视频节点已被移除。')
  if (active.has(id) || node.data.videoGenerationStatus === 'generating')
    throw new Error('该节点正在生成，请勿重复提交。')
  if (node.data.videoGenerationStatus === 'cancelled' && node.data.videoTaskId)
    throw new Error('上一次视频任务正在结算，请稍后重新生成。')
  assertVideoGenerationEnabled(id, flow)
  const linkedPrompt = getLinkedPromptText(id, flow.getNodes(), flow.getEdges());
  const prompt = syncLinkedPrompt(node.data.body, node.data.linkedPromptSnapshot ?? '', linkedPrompt);
  if (prompt !== node.data.body || (node.data.linkedPromptSnapshot ?? '') !== linkedPrompt) {
    flow.updateNodeData(id, { body: prompt, linkedPromptSnapshot: linkedPrompt || undefined });
  }
  const config = options.config ?? getVideoNodeConfig(node)
  const profile = getVideoModelProfile(config.model)
  if (!prompt.trim() || prompt.length > 20_000)
    throw new Error('提示词不能为空，且不能超过 20,000 个字符。')
  if (
    !profile.resolutions.includes(config.resolution) ||
    !profile.aspectRatios.includes(config.aspectRatio) ||
    !Number.isInteger(config.duration) ||
    config.duration < profile.minDuration ||
    config.duration > profile.maxDuration
  )
    throw new Error('视频参数不受当前模型支持，请检查设置。')
  if (node.data.referenceAssets?.some((asset) => asset.media.uploadStatus))
    throw new Error('参考素材尚未上传完成，请等待上传或移除失败的素材。')
  const generationPrompt = withUploadedReferenceMentions(
    prompt,
    node.data.referenceAssets
  )
  if (generationPrompt.length > 20_000)
    throw new Error('提示词和参考素材名称合计不能超过 20,000 个字符。')
  const references = selectVideoReferences(
    generationPrompt,
    getVideoReferences(id, flow.getNodes(), flow.getEdges()),
    config.model
  )
  const referenceSignature = (items: PromptReferenceCandidate[]) =>
    JSON.stringify(
      items.map((item) => ({
        name: item.referenceName,
        kind: item.mediaKind,
        url: item.storageUrl || item.url,
        valid: item.canReference
      }))
    )
  const preparedReferences = referenceSignature(references)
  const signature = videoWorkflowSignature(id, flow.getNodes(), flow.getEdges())
  active.add(id)
  flow.updateNodeData(id, {
    videoGenerationStatus: 'generating',
    videoGenerationStage: '正在准备视频素材',
    videoError: undefined
  })
  const stop = () => {
    if (options.wasStopped?.()) flow.updateNodeData(id, { videoGenerationStatus: 'cancelled', videoGenerationStage: undefined })
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    const providerResponse = await fetch('/api/video/config', {
      cache: 'no-store',
      signal
    })
    if (!providerResponse.ok) throw new Error('无法读取视频服务配置。')
    const provider =
      (await providerResponse.json()) as PublicVideoProviderConfig
    if (
      !provider.supported ||
      !provider.apiKeyConfigured ||
      !provider.modelConfigured ||
      !provider.baseUrlConfigured
    )
      throw new Error('视频服务尚未配置完整。')
    if (
      provider.model !== config.model ||
      provider.provider !== config.provider
    )
      throw new Error(
        '视频模型配置已改变，请重新准备方案或在节点检查后手动生成。'
      )
    const files = await Promise.all(
      references.map(async (candidate) => {
        let blob: Blob | undefined
        if (!candidate.storageUrl) {
          const response = await fetch(candidate.url, { signal })
          if (!response.ok)
            throw new Error(`无法读取素材：${candidate.fileName}`)
          blob = new Blob([await response.blob()], { type: candidate.mimeType })
          if (blob.size > 100 * 1024 * 1024)
            throw new Error('单个引用素材不能超过 100 MB。')
        }
        const durationSeconds =
          candidate.mediaKind === 'video' || candidate.mediaKind === 'audio'
            ? (candidate.durationSeconds ??
              (await getMediaDurationSeconds(
                candidate.url,
                candidate.mediaKind
              )))
            : undefined
        return { candidate, blob, durationSeconds }
      })
    )
    if (
      files.reduce((sum, file) => sum + (file.blob?.size ?? 0), 0) >
      200 * 1024 * 1024
    )
      throw new Error('引用素材总大小不能超过 200 MB。')
    const form = new FormData()
    form.set('prompt', generationPrompt)
    form.set('resolution', config.resolution)
    form.set('aspectRatio', config.aspectRatio)
    form.set('duration', String(config.duration))
    form.set(
      'referenceManifest',
      JSON.stringify(
        files.map(({ candidate, durationSeconds }) => ({
          referenceName: candidate.referenceName,
          kind: candidate.mediaKind,
          fileName: candidate.fileName.slice(0, 180),
          ...(durationSeconds ? { durationSeconds } : {}),
          ...(candidate.storageUrl ? { url: candidate.storageUrl } : {})
        }))
      )
    )
    files.forEach(({ candidate, blob }) => {
      if (blob) form.append('references', blob, candidate.fileName)
    })
    await options.beforeSubmit?.()
    signal.throwIfAborted()
    if (
      signature !== videoWorkflowSignature(id, flow.getNodes(), flow.getEdges())
    )
      throw new Error('视频参数、素材或连线已变化，未提交生成。')
    if (
      preparedReferences !==
      referenceSignature(
        selectVideoReferences(
          generationPrompt,
          getVideoReferences(id, flow.getNodes(), flow.getEdges()),
          config.model
        )
      )
    )
      throw new Error('参考素材处理结果已变化，未提交生成。')
    flow.updateNodeData(id, {
      videoConfig: config,
      videoTaskId: undefined,
      videoPointsSpent: undefined,
      videoGenerationStage: '正在提交视频任务'
    })
    const response = await fetchWithPointsUpdate('/api/video/generate', {
      method: 'POST',
      body: form,
      // Once the paid POST is sent, keep its receipt for settlement even if the Agent stops.
      signal: options.wasStopped ? undefined : signal
    })
    const payload = (await response.json()) as {
      task?: VideoTask
      error?: string
    }
    if (!response.ok || !payload.task?.id)
      throw new Error(payload.error || '无法创建视频任务。')
    if (signal.aborted) {
      if (options.wasStopped?.() && flow.getNodes().some((item) => item.id === id)) {
        const pending = payload.task.status === 'queued' || payload.task.status === 'running'
        flow.updateNodeData(id, { videoTaskId: pending ? payload.task.id : undefined, videoPointsSpent: payload.task.pointsSpent })
        await options.onTaskCreated?.()
      }
      signal.throwIfAborted()
    }
    flow.updateNodeData(id, {
      videoTaskId: payload.task.id,
      videoGenerationStage: '正在生成视频'
    })
    await options.onTaskCreated?.()
    signal.throwIfAborted()
    if (payload.task.status === 'failed')
      throw new Error(payload.task.error || '视频生成失败。')
    if (payload.task.status === 'succeeded')
      return await finishVideo(id, payload.task, flow, signal)
    else if (options.waitForCompletion !== false)
      return await pollVideo(id, payload.task.id, flow, signal)
  } catch (error) {
    if (!signal.aborted && flow.getNodes().some((item) => item.id === id))
      flow.updateNodeData(id, {
        videoGenerationStatus: 'failed',
        videoError: error instanceof Error ? error.message : '视频生成失败。'
      })
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    active.delete(id)
  }
}
