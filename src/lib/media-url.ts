import type { WorkflowMediaAsset } from './workflow-types';

export function getTosImagePreviewUrl(storageUrl: string): string {
  return `/api/storage/read?url=${encodeURIComponent(storageUrl)}`;
}

/** Same-origin preview URLs let canvas APIs read TOS images without bucket CORS setup. */
export function getWorkflowMediaUrl(media: WorkflowMediaAsset): string {
  if (media.kind === 'image' && media.storageUrl) {
    return getTosImagePreviewUrl(media.storageUrl);
  }
  return media.url;
}
