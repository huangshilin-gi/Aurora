import { createHash, createHmac, randomUUID } from 'node:crypto';

export type TosMediaKind = 'audio' | 'image' | 'video' | 'file';

type TosConfig = {
  accessKey: string;
  secretKey: string;
  region: string;
  endpoint: URL;
  publicBaseUrl: URL;
};

const prefixes: Record<TosMediaKind, string> = {
  audio: 'llm-auto',
  image: 'llm-image',
  video: 'llm-video',
  file: 'llm-file',
};

export class TosStorageError extends Error {
  constructor(message: string, public readonly status = 500) {
    super(message);
    this.name = 'TosStorageError';
  }
}

function getPublicBaseUrl(): URL {
  return new URL('https://t12.tos-cn-beijing.volces.com');
}

function getConfig(): TosConfig {
  const accessKey = process.env.TOS_ACCESS_KEY?.trim() ?? '';
  const secretKey = process.env.TOS_SECRET_KEY?.trim() ?? '';
  const region = 'cn-beijing';
  const endpointValue = 'https://t12.tos-cn-beijing.volces.com';

  if (!accessKey || !secretKey) {
    throw new TosStorageError('请在 .env.local 配置 TOS_ACCESS_KEY 和 TOS_SECRET_KEY。', 503);
  }

  let endpoint: URL;
  let publicBaseUrl: URL;
  try {
    endpoint = new URL(endpointValue);
    publicBaseUrl = getPublicBaseUrl();
  } catch {
    throw new TosStorageError('TOS 存储地址配置无效。', 503);
  }
  if (endpoint.protocol !== 'https:' || publicBaseUrl.protocol !== 'https:' || endpoint.search || endpoint.hash || publicBaseUrl.search || publicBaseUrl.hash) {
    throw new TosStorageError('TOS 地址必须是有效的 HTTPS 地址。', 503);
  }

  return { accessKey, secretKey, region, endpoint, publicBaseUrl };
}

export function isTosStorageConfigured(): boolean {
  return Boolean(process.env.TOS_ACCESS_KEY?.trim() && process.env.TOS_SECRET_KEY?.trim());
}

function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}

function encodeObjectPath(key: string): string {
  return key.split('/').map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');
}

function safeFileName(fileName: string): string {
  const leaf = fileName.split(/[\\/]/).pop() ?? 'asset';
  const safe = leaf.normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(-120);
  return safe || 'asset';
}

function keyFor(kind: TosMediaKind, fileName: string, objectName?: string): string {
  const suffix = objectName
    ? objectName.split('/').map((part) => safeFileName(part)).join('/')
    : `${randomUUID()}-${safeFileName(fileName)}`;
  return `${prefixes[kind]}/${suffix}`;
}

function getAuthorization(config: TosConfig, key: string, mimeType: string, payloadHash: string, timestamp: Date): Record<string, string> {
  const dateTime = timestamp.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = dateTime.slice(0, 8);
  const host = config.endpoint.host;
  const canonicalHeaders = [
    `content-type:${mimeType.trim()}`,
    `host:${host}`,
    `x-tos-content-sha256:${payloadHash}`,
    `x-tos-date:${dateTime}`,
  ].join('\n') + '\n';
  const signedHeaders = 'content-type;host;x-tos-content-sha256;x-tos-date';
  const canonicalRequest = [
    'PUT',
    `/${encodeObjectPath(key)}`,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const credentialScope = `${dateStamp}/${config.region}/tos/request`;
  const stringToSign = [
    'TOS4-HMAC-SHA256',
    dateTime,
    credentialScope,
    sha256(canonicalRequest),
  ].join('\n');
  const dateKey = hmac(config.secretKey, dateStamp);
  const regionKey = hmac(dateKey, config.region);
  const serviceKey = hmac(regionKey, 'tos');
  const signingKey = hmac(serviceKey, 'request');
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  return {
    authorization: `TOS4-HMAC-SHA256 Credential=${config.accessKey}/${credentialScope},SignedHeaders=${signedHeaders}, Signature=${signature}`,
    dateTime,
  };
}

export function isTosPublicObjectUrl(value: string, kind?: TosMediaKind): boolean {
  let url: URL;
  try {
    url = new URL(value);
    if (url.origin !== getPublicBaseUrl().origin || url.username || url.password || url.search || url.hash) return false;
  } catch {
    return false;
  }
  const path = decodeURIComponent(url.pathname);
  const validKinds = kind ? [kind] : (Object.keys(prefixes) as TosMediaKind[]);
  return validKinds.some((mediaKind) => path.startsWith(`/${prefixes[mediaKind]}/`));
}

export async function downloadFromTos(value: string, kind: TosMediaKind, maxBytes = 200 * 1024 * 1024, signal?: AbortSignal): Promise<Buffer> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TosStorageError('TOS 素材地址无效。', 400);
  }
  if (url.origin !== getPublicBaseUrl().origin || url.username || url.password || url.search || url.hash
    || !isTosPublicObjectUrl(value, kind)) {
    throw new TosStorageError('只允许读取本项目对应的 TOS 素材地址。', 400);
  }
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-store', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000) });
  } catch {
    throw new TosStorageError('无法读取 TOS 素材，请确认对象已设置公共读。', 502);
  }
  if (!response.ok) throw new TosStorageError('无法读取 TOS 素材，请确认对象已设置公共读。', 502);
  const contentLength = Number(response.headers.get('content-length') ?? 0);
  if (contentLength > maxBytes) throw new TosStorageError(`TOS 素材超过 ${Math.floor(maxBytes / 1024 / 1024)} MB。`, 413);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > maxBytes) throw new TosStorageError(`TOS 素材为空或超过 ${Math.floor(maxBytes / 1024 / 1024)} MB。`, 413);
  return bytes;
}

export async function uploadToTos(input: {
  kind: TosMediaKind;
  fileName: string;
  mimeType: string;
  bytes: Buffer;
  objectName?: string;
  signal?: AbortSignal;
}): Promise<{ url: string; key: string }> {
  const config = getConfig();
  if (input.bytes.length === 0) throw new TosStorageError('不能上传空文件。', 400);
  const key = keyFor(input.kind, input.fileName, input.objectName);
  const encodedPath = encodeObjectPath(key);
  const requestUrl = new URL(`/${encodedPath}`, config.endpoint);
  const payloadHash = sha256(input.bytes);
  const signed = getAuthorization(config, key, input.mimeType, payloadHash, new Date());

  let response: Response;
  try {
    response = await fetch(requestUrl, {
      method: 'PUT',
      headers: {
        authorization: signed.authorization,
        'content-type': input.mimeType,
        'x-tos-content-sha256': payloadHash,
        'x-tos-date': signed.dateTime,
      },
      body: new Uint8Array(input.bytes),
      cache: 'no-store',
      signal: input.signal,
    });
  } catch {
    throw new TosStorageError('无法连接火山 TOS，请检查网络和存储桶配置。', 502);
  }

  if (!response.ok) {
    console.error('[tos] object upload failed', {
      status: response.status,
      requestId: response.headers.get('x-tos-request-id') ?? undefined,
      errorId: response.headers.get('x-tos-id-2') ?? undefined,
    });
    throw new TosStorageError(response.status === 401 || response.status === 403
      ? 'TOS 鉴权失败或当前 AK 没有该存储桶的写入权限。'
      : '火山 TOS 上传失败，请检查存储桶、区域及对象权限配置。', 502);
  }

  const publicBase = config.publicBaseUrl.toString().replace(/\/$/, '');
  return { key, url: `${publicBase}/${encodedPath}` };
}

export async function uploadRemoteVideo(videoUrl: string, taskId: string): Promise<string> {
  const config = getConfig();
  let remoteUrl: URL;
  try {
    remoteUrl = new URL(videoUrl);
  } catch {
    throw new TosStorageError('视频服务返回了无效的视频地址。', 502);
  }
  const host = remoteUrl.hostname.toLowerCase();
  if (remoteUrl.protocol !== 'https:' || remoteUrl.username || remoteUrl.password
    || !(host.endsWith('.volces.com') || host.endsWith('.volcengine.com'))) {
    throw new TosStorageError('视频服务返回的视频地址不受支持。', 502);
  }
  if (isTosPublicObjectUrl(videoUrl, 'video')) return videoUrl;

  let response: Response;
  try {
    response = await fetch(remoteUrl, { cache: 'no-store', signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new TosStorageError('无法下载即梦生成的视频，请稍后重试。', 502);
  }
  const maxBytes = 500 * 1024 * 1024;
  const contentLength = Number(response.headers.get('content-length') ?? 0);
  if (!response.ok || (contentLength > 0 && contentLength > maxBytes)) {
    throw new TosStorageError('下载即梦生成的视频失败或文件过大。', 502);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > maxBytes) throw new TosStorageError('即梦生成的视频文件为空或超过 500 MB。', 502);
  const mimeType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase().startsWith('video/')
    ? response.headers.get('content-type')!.split(';')[0].trim().toLowerCase()
    : 'video/mp4';
  const safeTaskId = taskId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 160) || randomUUID();
  const extension = mimeType === 'video/quicktime' ? '.mov' : '.mp4';
  const uploaded = await uploadToTos({
    kind: 'video',
    fileName: `${safeTaskId}${extension}`,
    objectName: `generated/${safeTaskId}${extension}`,
    mimeType,
    bytes,
  });
  return uploaded.url;
}

