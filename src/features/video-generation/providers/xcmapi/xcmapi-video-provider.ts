import { randomUUID } from 'node:crypto'
import { uploadToTos } from '@/lib/tos-storage'
import type {
  CreateVideoInput,
  VideoProviderCredentials,
  VideoTask
} from '../../types'
import type { VideoGenerationProvider } from '../video-generation-provider'

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined
}

function getErrorMessage(payload: unknown): string | undefined {
  const record = asRecord(payload)
  if (!record) return undefined
  const error = record.error
  const errorMessage = asRecord(error)?.message
  for (const value of [errorMessage, error, record.message, record.detail]) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  if (Array.isArray(record.detail)) {
    const messages = record.detail
      .map((item) => asRecord(item)?.msg)
      .filter((value) => typeof value === 'string')
    if (messages.length) return messages.join('；')
  }
  return undefined
}

function redactApiKey(message: string, apiKey: string): string {
  return (apiKey ? message.replaceAll(apiKey, '[已隐藏]') : message)
    .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [已隐藏]')
    .slice(0, 2_000)
}

function nestedRecords(value: unknown): JsonRecord[] {
  const record = asRecord(value)
  if (!record) return []
  return [
    record,
    ...['data', 'task', 'result', 'output'].flatMap((key) =>
      nestedRecords(record[key])
    )
  ]
}

function findVideoUrl(payload: unknown): string | undefined {
  for (const record of nestedRecords(payload)) {
    for (const key of [
      'video_url',
      'videoUrl',
      'download_url',
      'downloadUrl',
      'url'
    ]) {
      const value = record[key]
      if (typeof value === 'string' && /^https:\/\//i.test(value)) return value
      const nestedUrl = asRecord(value)?.url
      if (typeof nestedUrl === 'string' && /^https:\/\//i.test(nestedUrl))
        return nestedUrl
    }
  }
  return undefined
}

function normalizeTask(
  payloadValue: unknown,
  fallbackId?: string,
  contentUrl?: string
): VideoTask {
  const records = nestedRecords(payloadValue)
  if (!records.length) throw new Error('XCMAPI 返回的数据格式无效。')
  const idValue = [...records]
    .reverse()
    .map(
      (record) =>
        record.task_id ?? record.taskId ?? record.id ?? record.request_id
    )
    .find((value) => typeof value === 'string' && value)
  const id = typeof idValue === 'string' ? idValue : fallbackId
  if (!id) throw new Error('XCMAPI 没有返回任务编号。')

  const statuses = [...records]
    .reverse()
    .map((record) => String(record.status ?? record.state ?? '').toLowerCase())
    .filter(Boolean)
  const recognizedStatuses = [
    'succeeded',
    'success',
    'completed',
    'complete',
    'done',
    'failed',
    'error',
    'expired',
    'cancelled',
    'canceled',
    'rejected',
    'running',
    'processing',
    'in_progress',
    'in-progress',
    'queued',
    'pending',
    'created'
  ]
  const statusValue =
    statuses.find((status) => recognizedStatuses.includes(status)) ??
    statuses[0] ??
    'queued'
  const hasUnknownStatus =
    statuses.length > 0 && !recognizedStatuses.includes(statusValue)
  const videoUrl = findVideoUrl(payloadValue)
  const errorMessage = records.map(getErrorMessage).find(Boolean)
  const status =
    ['succeeded', 'success', 'completed', 'complete', 'done'].includes(
      statusValue
    ) || videoUrl
      ? 'succeeded'
      : [
            'failed',
            'error',
            'expired',
            'cancelled',
            'canceled',
            'rejected'
          ].includes(statusValue) || hasUnknownStatus
        ? 'failed'
        : ['running', 'processing', 'in_progress', 'in-progress'].includes(
              statusValue
            )
          ? 'running'
          : 'queued'

  return {
    id,
    status,
    ...(videoUrl
      ? { videoUrl }
      : status === 'succeeded' && contentUrl
        ? { videoUrl: contentUrl }
        : {}),
    ...(status === 'failed'
      ? {
          error:
            errorMessage ||
            (hasUnknownStatus
              ? `XCMAPI 返回未识别的任务状态“${statusValue.slice(0, 60)}”，已停止自动查询。请保留任务编号：${id}`
              : '视频生成失败，请检查素材和模型设置后重试。')
        }
      : {})
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new Error('XCMAPI 返回了无法识别的响应。')
  }
}

async function requestJson(
  url: string,
  apiKey: string,
  init?: RequestInit
): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...init?.headers
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000)
    })
  } catch {
    throw new Error('无法连接 XCMAPI 视频服务，请检查网络后重试。')
  }

  if (!response.ok) {
    console.error('[video] XCMAPI request failed', { status: response.status })
    const errorPayload: unknown = await response.json().catch(() => undefined)
    const providerMessage = getErrorMessage(errorPayload)
    if (providerMessage) {
      throw new Error(
        `中转视频生成维护中（HTTP ${response.status}）：${redactApiKey(providerMessage, apiKey)}`
      )
    }
    throw new Error(
      response.status === 401 || response.status === 403
        ? '中转 API Key 无效或当前账号未开通该视频模型。'
        : response.status === 429
          ? 'XCMAPI 视频服务繁忙或额度不足，请稍后重试。'
          : 'XCMAPI 视频服务暂时无法完成请求，请检查模型配置后重试。'
    )
  }

  return readJson(response)
}

async function downloadCompletedVideo(
  task: VideoTask,
  credentials: VideoProviderCredentials
): Promise<VideoTask> {
  if (task.status !== 'succeeded' || !task.id) return task
  const contentUrl = `${credentials.baseUrl}/v1/videos/${encodeURIComponent(task.id)}/content`
  let response: Response
  try {
    response = await fetch(contentUrl, {
      headers: { Authorization: `Bearer ${credentials.apiKey}` },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(120_000)
    })
  } catch {
    throw new Error('无法从 XCMAPI 下载生成的视频，请稍后查询任务。')
  }
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.get('location')
    if (!location) throw new Error('XCMAPI 视频下载跳转缺少目标地址。')
    let redirectUrl: URL
    try {
      redirectUrl = new URL(location, contentUrl)
    } catch {
      throw new Error('XCMAPI 视频下载跳转地址无效。')
    }
    if (
      redirectUrl.protocol !== 'https:' ||
      redirectUrl.username ||
      redirectUrl.password ||
      redirectUrl.hash
    ) {
      throw new Error('XCMAPI 视频下载跳转地址不安全。')
    }
    try {
      // The API key is intentionally omitted when fetching the redirected media URL.
      response = await fetch(redirectUrl, {
        cache: 'no-store',
        signal: AbortSignal.timeout(120_000)
      })
    } catch {
      throw new Error('无法下载 XCMAPI 返回的视频文件。')
    }
  }
  if (!response.ok) throw new Error('XCMAPI 任务已完成，但下载视频失败。')

  const contentType =
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ??
    ''
  if (contentType.includes('json')) {
    const videoUrl = findVideoUrl(await readJson(response))
    if (!videoUrl) throw new Error('XCMAPI 下载接口没有返回视频文件或地址。')
    let videoResponse: Response
    try {
      videoResponse = await fetch(videoUrl, {
        cache: 'no-store',
        signal: AbortSignal.timeout(120_000)
      })
    } catch {
      throw new Error('无法下载 XCMAPI 返回的视频文件。')
    }
    if (!videoResponse.ok) throw new Error('下载 XCMAPI 返回的视频文件失败。')
    response = videoResponse
  }

  const maxBytes = 500 * 1024 * 1024
  const contentLength = Number(response.headers.get('content-length') ?? 0)
  if (contentLength > maxBytes)
    throw new Error('生成的视频超过 500 MB，无法保存到素材存储。')
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!bytes.length || bytes.length > maxBytes)
    throw new Error('生成的视频为空或超过 500 MB。')
  const mimeType = response.headers
    .get('content-type')
    ?.split(';')[0]
    .trim()
    .toLowerCase()
    .startsWith('video/')
    ? response.headers.get('content-type')!.split(';')[0].trim().toLowerCase()
    : 'video/mp4'
  const stored = await uploadToTos({
    kind: 'video',
    fileName: `${task.id}.mp4`,
    mimeType,
    bytes,
    objectName: `${task.id}.mp4`
  })
  return { ...task, videoUrl: stored.url }
}

function createRequestBody(input: CreateVideoInput) {
  const images = input.references
    .filter((reference) => reference.kind === 'image')
    .map((reference) => reference.publicUrl)
  const videos = input.references
    .filter((reference) => reference.kind === 'video')
    .map((reference) => ({
      url: reference.publicUrl,
      duration_seconds: reference.durationSeconds
    }))
  const audios = input.references
    .filter((reference) => reference.kind === 'audio')
    .map((reference) => ({
      url: reference.publicUrl,
      duration_seconds: reference.durationSeconds
    }))

  return {
    model: input.model,
    client_request_id: randomUUID(),
    prompt: input.prompt,
    duration: input.duration,
    ratio: input.aspectRatio,
    resolution: input.resolution,
    ...(images.length ? { images } : {}),
    ...(videos.length ? { videos } : {}),
    ...(audios.length ? { audios } : {})
  }
}

export const xcmapiVideoProvider: VideoGenerationProvider = {
  id: 'xcmapi',
  label: 'XCMAPI 中转',
  async createTask(
    input: CreateVideoInput,
    credentials: VideoProviderCredentials
  ): Promise<VideoTask> {
    const payload = await requestJson(
      `${credentials.baseUrl}/v1/videos/generations`,
      credentials.apiKey,
      {
        method: 'POST',
        body: JSON.stringify(createRequestBody(input))
      }
    )
    const task = normalizeTask(payload)
    if (task.error) task.error = redactApiKey(task.error, credentials.apiKey)
    return downloadCompletedVideo(task, credentials)
  },
  async getTask(
    taskId: string,
    credentials: VideoProviderCredentials
  ): Promise<VideoTask> {
    const safeTaskId = encodeURIComponent(taskId)
    const payload = await requestJson(
      `${credentials.baseUrl}/v1/videos/${safeTaskId}`,
      credentials.apiKey
    )
    const task = normalizeTask(payload, taskId)
    if (task.error) task.error = redactApiKey(task.error, credentials.apiKey)
    return downloadCompletedVideo(task, credentials)
  }
}
