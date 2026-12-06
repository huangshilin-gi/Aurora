import { CanvasWorkspace } from '@/components/workspace/CanvasWorkspace';
import { getAgentChatModels } from '@/lib/agent-models';

export default async function CanvasPage({ params }: { params: Promise<{ canvasId: string }> }) {
  const { canvasId } = await params;
  return <CanvasWorkspace key={canvasId} canvasId={canvasId} chatModels={getAgentChatModels()} />;
}
