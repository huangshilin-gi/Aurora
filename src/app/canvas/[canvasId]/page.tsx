import { CanvasWorkspace } from '@/components/workspace/CanvasWorkspace';

export default async function CanvasPage({ params }: { params: Promise<{ canvasId: string }> }) {
  const { canvasId } = await params;
  return <CanvasWorkspace key={canvasId} canvasId={canvasId} />;
}
