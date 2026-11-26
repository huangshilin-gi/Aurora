import { xcmapiVideoProvider } from './xcmapi/xcmapi-video-provider';
import type { VideoGenerationProvider } from './video-generation-provider';

const providers: Record<string, VideoGenerationProvider> = {
  [xcmapiVideoProvider.id]: xcmapiVideoProvider,
};

export function getVideoProvider(id: string): VideoGenerationProvider | undefined {
  return providers[id];
}
