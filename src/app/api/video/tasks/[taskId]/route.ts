import { VideoGenerationServiceError, getVideoTask } from '@/features/video-generation/service';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(_request: Request, context: RouteContext<'/api/video/tasks/[taskId]'>) {
  const { taskId } = await context.params;
  if (!taskId || taskId.length > 200) return Response.json({ error: '视频任务编号无效。' }, { status: 400 });
  try {
    const task = await getVideoTask(taskId);
    return Response.json({ task }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof VideoGenerationServiceError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '无法查询视频生成状态，请稍后重试。' }, { status: 500 });
  }
}
