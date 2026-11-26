'use client';

import { useEffect } from 'react';
import { isVideoNodeRunning, resumeVideoNode, type VideoFlow } from './workflow';

/** Poll an existing task even with the settings panel closed; never create a task on mount. */
export function useVideoTask(id: string, taskId: string | undefined, generating: boolean, flow: VideoFlow) {
  useEffect(() => {
    if (!taskId || !generating) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const resume = () => {
      if (isVideoNodeRunning(id)) timer = setTimeout(resume, 3000);
      else void resumeVideoNode(id, flow, controller.signal);
    };
    timer = setTimeout(resume, 1000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, taskId, generating, flow]);
}
