'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CanvasDeletedError, CanvasMediaSession, describeStorageError, saveCanvas } from './canvas-repository';
import { CanvasSaveQueue } from './canvas-save-queue';
import type { CanvasDocument } from './types';

const autosaveDebounceMs = 1_000;

export function useCanvasAutosave(canvas: CanvasDocument, mediaSession: CanvasMediaSession) {
  const queue = useMemo(() => new CanvasSaveQueue((snapshot, signal) => saveCanvas(snapshot, mediaSession, signal)), [mediaSession]);
  const mounted = useRef(true);
  const deleted = useRef(false);
  const [status, setStatus] = useState<'saved' | 'saving' | 'error' | 'deleted'>('saved');
  const [error, setError] = useState('');

  const flush = useCallback(async (): Promise<boolean> => {
    if (deleted.current) return true;
    try {
      await queue.flush();
      if (mounted.current) { setStatus(queue.hasChanges ? 'saving' : 'saved'); setError(''); }
      return true;
    } catch (cause) {
      deleted.current = cause instanceof CanvasDeletedError;
      if (mounted.current) { setStatus(deleted.current ? 'deleted' : 'error'); setError(describeStorageError(cause)); }
      // Deletion in another tab should allow returning without recreating the record.
      return deleted.current;
    }
  }, [queue]);

  useLayoutEffect(() => {
    queue.update(canvas);
    if (!deleted.current) setStatus('saving');
  }, [canvas, queue]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void flush(); }, autosaveDebounceMs);
    return () => window.clearTimeout(timer);
  }, [canvas, flush]);

  useEffect(() => {
    mounted.current = true;
    const saveWhenHidden = () => { if (document.visibilityState === 'hidden') void flush(); };
    const saveOnExit = () => { void flush(); };
    // Warn only while there are changes which have not reached durable storage.
    const protectUnsavedChanges = (event: BeforeUnloadEvent) => {
      if (deleted.current || !queue.hasChanges) return;
      void flush();
      event.preventDefault();
      event.returnValue = '';
    };
    document.addEventListener('visibilitychange', saveWhenHidden);
    window.addEventListener('pagehide', saveOnExit);
    window.addEventListener('beforeunload', protectUnsavedChanges);
    return () => {
      mounted.current = false;
      document.removeEventListener('visibilitychange', saveWhenHidden);
      window.removeEventListener('pagehide', saveOnExit);
      window.removeEventListener('beforeunload', protectUnsavedChanges);
      void flush();
    };
  }, [flush, queue]);

  return { status, error, flush };
}
