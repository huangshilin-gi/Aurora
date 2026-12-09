'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';

type ImageDimensions = { width: number; height: number };

function loadImage(url: string, signal: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }

    const image = new Image();
    if (/^https?:/i.test(url)) image.crossOrigin = 'anonymous';

    const cleanup = () => {
      signal.removeEventListener('abort', handleAbort);
      image.onload = null;
      image.onerror = null;
    };
    const handleAbort = () => {
      cleanup();
      image.src = '';
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    let decoding = false;
    const handleLoad = () => {
      if (decoding) return;
      decoding = true;
      const decoded = typeof image.decode === 'function' ? image.decode() : Promise.resolve();
      void decoded.then(() => {
        cleanup();
        if (signal.aborted) reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
        else resolve(image);
      }).catch((error: unknown) => {
        cleanup();
        reject(error);
      });
    };
    const handleError = () => {
      cleanup();
      reject(new Error('无法读取原图，请重试。'));
    };

    signal.addEventListener('abort', handleAbort, { once: true });
    image.onload = handleLoad;
    image.onerror = handleError;
    image.src = url;
    if (image.complete && image.naturalWidth > 0) handleLoad();
  });
}

export function useImageEditPreview(media: WorkflowMediaAsset, options: { preloadOriginal?: boolean } = {}) {
  const previewUrl = getImagePreviewUrl(media);
  const originalUrl = getWorkflowMediaUrl(media);
  const originalLoad = useRef<{ url: string; promise: Promise<HTMLImageElement> } | null>(null);
  const originalLoadController = useRef<AbortController | null>(null);
  const [previewState, setPreviewState] = useState<{ url: string; dimensions: ImageDimensions }>();
  const [originalState, setOriginalState] = useState<{ url: string; dimensions: ImageDimensions }>();

  const loadOriginal = useCallback(() => {
    let request = originalLoad.current;
    if (!request || request.url !== originalUrl) {
      originalLoadController.current?.abort();
      const controller = new AbortController();
      originalLoadController.current = controller;
      const promise = loadImage(originalUrl, controller.signal).then((image) => {
        setOriginalState({ url: originalUrl, dimensions: { width: image.naturalWidth, height: image.naturalHeight } });
        return image;
      });
      request = { url: originalUrl, promise };
      originalLoad.current = request;
      void promise.catch(() => {
        if (originalLoad.current?.promise === promise) {
          originalLoad.current = null;
          originalLoadController.current = null;
        }
      });
    }
    return request.promise;
  }, [originalUrl]);

  const onPreviewLoad = useCallback((image: HTMLImageElement) => {
    setPreviewState({ url: previewUrl, dimensions: { width: image.naturalWidth, height: image.naturalHeight } });
    if (options.preloadOriginal !== false) void loadOriginal().catch(() => {});
  }, [loadOriginal, options.preloadOriginal, previewUrl]);

  const dimensions = previewState?.url === previewUrl ? previewState.dimensions : undefined;
  const originalDimensions = originalState?.url === originalUrl ? originalState.dimensions : undefined;

  useEffect(() => () => originalLoadController.current?.abort(), []);

  return { previewUrl, dimensions, originalDimensions, onPreviewLoad, loadOriginal };
}
