import { isTosPublicObjectUrl, uploadRemoteVideo } from '@/lib/tos-storage';
import type { VideoTask } from './types';

export async function persistGeneratedVideo(task: VideoTask): Promise<VideoTask> {
  if (task.status !== 'succeeded' || !task.videoUrl || isTosPublicObjectUrl(task.videoUrl, 'video')) return task;
  return { ...task, videoUrl: await uploadRemoteVideo(task.videoUrl, task.id) };
}
