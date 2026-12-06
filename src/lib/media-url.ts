import type { WorkflowMediaAsset } from './workflow-types'

const tosOrigin = 'https://t12.tos-cn-beijing.volces.com'
const tosImagePrefixes = ['/llm-image/', '/create-img/']
const tosImageProcess = 'x-tos-process=image/resize,w_600/format,webp'

function isProcessableTosImage(url: URL) {
  return (
    url.origin === tosOrigin &&
    tosImagePrefixes.some((prefix) => url.pathname.startsWith(prefix)) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  )
}

function getTosImagePreviewUrl(
  storageUrl: string,
  processWebp = false
): string {
  if (!processWebp)
    return `/api/storage/read?url=${encodeURIComponent(storageUrl)}`

  let url: URL
  try {
    url = new URL(storageUrl)
  } catch {
    return storageUrl
  }

  if (!isProcessableTosImage(url)) return storageUrl
  url.search = tosImageProcess
  return url.toString()
}

/** Return the original-size, same-origin media URL used by edits, generation references, and downloads. */
export function getWorkflowMediaUrl(media: WorkflowMediaAsset): string {
  if (media.kind === 'image' && media.storageUrl) {
    return getTosImagePreviewUrl(media.storageUrl)
  }
  return media.url
}

/** Return a browser-compatible WebP TOS representation for display while preserving the original media URL for every image operation. */
type WorkflowImagePreviewSource = Pick<
  WorkflowMediaAsset,
  'url' | 'storageUrl'
> &
  (
    | { kind: WorkflowMediaAsset['kind'] }
    | { mediaKind: WorkflowMediaAsset['kind'] }
  )

export function getImagePreviewUrl(
  source: string | WorkflowImagePreviewSource
): string {
  if (typeof source === 'string') return getTosImagePreviewUrl(source, true)

  const media = source
  const kind = 'kind' in media ? media.kind : media.mediaKind
  if (kind !== 'image') return media.url
  const original = media.storageUrl ?? media.url
  try {
    if (isProcessableTosImage(new URL(original)))
      return getTosImagePreviewUrl(original, true)
  } catch {}
  return media.url
}
