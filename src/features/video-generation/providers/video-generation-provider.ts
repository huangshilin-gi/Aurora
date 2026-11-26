import type { CreateVideoInput, VideoProviderCredentials, VideoTask } from '../types';

/** Provider boundary for asynchronous video tasks; vendor wire details stay inside adapters. */
export interface VideoGenerationProvider {
  readonly id: string;
  readonly label: string;
  createTask(input: CreateVideoInput, credentials: VideoProviderCredentials): Promise<VideoTask>;
  getTask(taskId: string, credentials: VideoProviderCredentials): Promise<VideoTask>;
}
