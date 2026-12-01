import { arkImageProvider } from './ark/ark-image-provider';
import { openAIImageProvider } from './openai/openai-image-provider';
import type { ImageGenerationProvider } from './image-generation-provider';

export const imageProviders: readonly ImageGenerationProvider[] = [openAIImageProvider, arkImageProvider];
