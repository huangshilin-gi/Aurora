export const maxUploadFileBytes = 200 * 1024 * 1024;
export const maxUploadTotalBytes = 250 * 1024 * 1024;
export const maxUploadFileCount = 40;

const mimeByExtension: Record<string, string> = {
  aac: 'audio/aac', flac: 'audio/flac', m4a: 'audio/mp4', mp3: 'audio/mpeg', oga: 'audio/ogg', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
  avif: 'image/avif', gif: 'image/gif', jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  m4v: 'video/x-m4v', mov: 'video/quicktime', mp4: 'video/mp4', ogv: 'video/ogg', webm: 'video/webm',
  md: 'text/markdown', markdown: 'text/markdown',
};

const supportedMimeTypes = new Set([...Object.values(mimeByExtension), 'text/plain']);
export const storageUploadAccept = [...supportedMimeTypes, ...Object.keys(mimeByExtension).map((extension) => `.${extension}`)].join(',');

export function describeUploadFile(file: Pick<File, 'name' | 'type'>) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  const expectedMimeType = mimeByExtension[extension];
  const mimeType = file.type.toLowerCase() || expectedMimeType || '';
  if (!supportedMimeTypes.has(mimeType) || (expectedMimeType && expectedMimeType !== mimeType)) return null;
  const kind = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : mimeType.startsWith('audio/') ? 'audio' : 'file';
  return { kind, mimeType } as const;
}
