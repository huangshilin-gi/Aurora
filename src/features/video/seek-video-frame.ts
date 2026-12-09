const videoFrameWaitTimeoutMs = 30_000;
const videoFramePollIntervalMs = 100;
const videoFrameTimeToleranceSeconds = 0.08;

function isVideoFrameReady(video: HTMLVideoElement, targetTime: number) {
  return video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
    && !video.seeking
    && Math.abs(video.currentTime - targetTime) <= videoFrameTimeToleranceSeconds;
}

function waitForVideoFrame(video: HTMLVideoElement, targetTime: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    let timeout: number | undefined;
    let poll: number | undefined;

    const cleanup = () => {
      if (timeout !== undefined) window.clearTimeout(timeout);
      if (poll !== undefined) window.clearInterval(poll);
      video.removeEventListener('seeked', checkReady);
      video.removeEventListener('loadeddata', checkReady);
      video.removeEventListener('canplay', checkReady);
      video.removeEventListener('timeupdate', checkReady);
      video.removeEventListener('error', handleError);
      signal?.removeEventListener('abort', handleAbort);
    };

    const finish = (error?: Error) => {
      cleanup();
      if (error) reject(error);
      else resolve();
    };

    const checkReady = () => {
      if (isVideoFrameReady(video, targetTime)) finish();
    };

    const handleError = () => finish(new Error('无法读取视频帧，请检查视频格式或重新上传素材。'));
    const handleAbort = () => finish(new DOMException('转换已取消。', 'AbortError'));

    video.addEventListener('seeked', checkReady);
    video.addEventListener('loadeddata', checkReady);
    video.addEventListener('canplay', checkReady);
    video.addEventListener('timeupdate', checkReady);
    video.addEventListener('error', handleError, { once: true });
    signal?.addEventListener('abort', handleAbort, { once: true });

    if (signal?.aborted) {
      handleAbort();
      return;
    }
    timeout = window.setTimeout(() => finish(new Error('视频定位超时，请稍后重试。')), videoFrameWaitTimeoutMs);
    poll = window.setInterval(checkReady, videoFramePollIntervalMs);
    checkReady();
  });
}

export async function seekVideoToFrame(video: HTMLVideoElement, time: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    throw new Error('视频时长暂不可用，请稍后重试。');
  }

  const targetTime = Math.max(0, Math.min(time, video.duration - 0.001));
  if (Math.abs(video.currentTime - targetTime) > 0.01) video.currentTime = targetTime;
  await waitForVideoFrame(video, targetTime, signal);
  signal?.throwIfAborted();
}
