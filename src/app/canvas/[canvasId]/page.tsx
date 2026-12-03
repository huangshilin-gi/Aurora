import { CanvasWorkspace } from '@/components/workspace/CanvasWorkspace';

export default async function CanvasPage({ params }: { params: Promise<{ canvasId: string }> }) {
  const { canvasId } = await params;
  const chatModel = process.env.CHAT_MODEL?.trim();
  return <CanvasWorkspace key={canvasId} canvasId={canvasId} chatModel={chatModel} />;
}
