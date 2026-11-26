import type { CreateVideoInput, VideoProviderCredentials, VideoTask } from '../../types';
import type { VideoGenerationProvider } from '../video-generation-provider';

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as JsonRecord : undefined;
}

function findVideoUrl(payload: JsonRecord): string | undefined {
  const direct = payload.video_url ?? payload.videoUrl ?? payload.url;
  if (typeof direct === 'string' && /^https?:\/\//i.test(direct)) return direct;
  const content = asRecord(payload.content);
  const contentUrl = content?.video_url ?? content?.videoUrl ?? content?.url;
  if (typeof contentUrl === 'string' && /^https?:\/\//i.test(contentUrl)) return contentUrl;
  const contentVideoUrl = asRecord(contentUrl);
  if (typeof contentVideoUrl?.url === 'string' && /^https?:\/\//i.test(contentVideoUrl.url)) return contentVideoUrl.url;
  const output = asRecord(payload.output);
  const outputUrl = output?.video_url ?? output?.videoUrl ?? output?.url;
  if (typeof outputUrl === 'string' && /^https?:\/\//i.test(outputUrl)) return outputUrl;

  const contentItems = Array.isArray(payload.content) ? payload.content : [];
  for (const item of contentItems) {
    const record = asRecord(item);
    const videoUrl = asRecord(record?.video_url);
    if (typeof videoUrl?.url === 'string' && /^https?:\/\//i.test(videoUrl.url)) return videoUrl.url;
  }
  return undefined;
}

function normalizeTask(payloadValue: unknown): VideoTask {
  const payload = asRecord(payloadValue);
  if (!payload) throw new Error('视频服务返回的数据格式无效。');
  const id = payload.id ?? payload.task_id ?? payload.taskId;
  if (typeof id !== 'string' || !id) throw new Error('视频服务没有返回任务编号。');
  const statusValue = String(payload.status ?? 'queued').toLowerCase();
  const videoUrl = findVideoUrl(payload);
  const errorRecord = asRecord(payload.error);
  const status = ['succeeded', 'success', 'completed', 'complete'].includes(statusValue) || videoUrl
    ? 'succeeded'
    : ['failed', 'error', 'cancelled', 'canceled'].includes(statusValue)
      ? 'failed'
      : ['running', 'processing', 'in_progress', 'in-progress'].includes(statusValue)
        ? 'running'
        : 'queued';
  return {
    id,
    status,
    ...(videoUrl ? { videoUrl } : {}),
    ...(status === 'failed' ? { error: typeof errorRecord?.message === 'string' ? errorRecord.message : '视频生成失败，请检查素材和模型设置后重试。' } : {}),
  };
}

async function requestJson(url: string, apiKey: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...init?.headers,
      },
      cache: 'no-store',
    });
  } catch {
    throw new Error('无法连接即梦视频服务，请检查服务地址和网络后重试。');
  }

  if (!response.ok) {
    // Do not forward vendor response bodies: they may contain endpoint or account details.
    console.error('[video] provider request failed', { status: response.status });
    throw new Error(response.status === 401 || response.status === 403
      ? '即梦 API Key 无效或未开通视频模型权限。'
      : response.status === 429
        ? '即梦视频服务繁忙或额度不足，请稍后重试。'
        : '即梦视频服务暂时无法完成请求，请检查模型配置后重试。');
  }

  try {
    return await response.json();
  } catch {
    throw new Error('即梦视频服务返回了无法识别的响应。');
  }
}

function createContent(input: CreateVideoInput): Array<Record<string, unknown>> {
  return [
    { type: 'text', text: input.prompt },
    ...input.references.map((reference) => {
      const role = input.mode === 'video-reference'
        ? reference.kind === 'image' ? 'reference_image' : 'reference_video'
        : undefined;
      return reference.kind === 'image'
        ? { type: 'image_url', image_url: { url: reference.publicUrl }, ...(role ? { role } : {}) }
        : { type: 'video_url', video_url: { url: reference.publicUrl }, ...(role ? { role } : {}) };
    }),
  ];
}

/**
 * The Ark task adapter isolates provider-specific request/response mapping.
 * Keep this boundary small so it can be aligned against the confirmed official API contract.
 */
export const doubaoVideoProvider: VideoGenerationProvider = {
  id: 'doubao',
  label: '即梦（火山方舟）',
  async createTask(input: CreateVideoInput, credentials: VideoProviderCredentials): Promise<VideoTask> {
    const payload = await requestJson(`${credentials.baseUrl}/contents/generations/tasks`, credentials.apiKey, {
      method: 'POST',
      body: JSON.stringify({
        model: credentials.model,
        content: createContent(input),
        resolution: input.resolution.toLowerCase(),
        ratio: input.aspectRatio,
        ...(input.mode === 'video-reference' ? { omni_reference_task_type: 'reference' } : {}),
        ...(input.mode === 'video-reference' ? {} : { duration: input.duration }),
      }),
    });
    return normalizeTask(payload);
  },
  async getTask(taskId: string, credentials: VideoProviderCredentials): Promise<VideoTask> {
    const safeTaskId = encodeURIComponent(taskId);
    const payload = await requestJson(`${credentials.baseUrl}/contents/generations/tasks/${safeTaskId}`, credentials.apiKey);
    return normalizeTask(payload);
  },
};
