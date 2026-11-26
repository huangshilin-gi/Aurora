import { openAIImageProvider } from './openai/openai-image-provider';
import type { ImageGenerationProvider } from './image-generation-provider';

// 新增厂商时在此注册 adapter，避免把厂商分支散落到 API 路由或节点 UI。
const providers: Record<string, ImageGenerationProvider> = {
  [openAIImageProvider.id]: openAIImageProvider,
};

export function getImageProvider(id: string): ImageGenerationProvider | undefined {
  return providers[id];
}
