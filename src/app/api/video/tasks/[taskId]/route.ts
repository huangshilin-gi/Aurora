import { VideoGenerationServiceError, getVideoTask } from '@/features/video-generation/service';
import { requirePointsUser } from '@/lib/points';
import { getTrackedVideoTask, isTrackedVideoTask, reportVideoTask } from '@/features/video-generation/points';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function GET(_request: Request, context: RouteContext<'/api/video/tasks/[taskId]'>) {
  const { taskId } = await context.params;
  if (!taskId || taskId.length > 200) return Response.json({ error: '视频任务编号无效。' }, { status: 400 });
  try {
    let task;
    if (isTrackedVideoTask(taskId)) {
      const user = await requirePointsUser();
      if (user instanceof Response) return user;
      const id = taskId.slice('aurora-'.length);
      if (!/^[\da-f-]{36}$/i.test(id)) return Response.json({ error: '视频任务编号无效。' }, { status: 400 });
      const tracked = await getTrackedVideoTask(id, user.id);
      if (!tracked?.provider_task_id) return Response.json({ error: '未找到视频任务。' }, { status: 404 });
      task = await reportVideoTask(await getVideoTask(tracked.provider_task_id), id, tracked.points);
    } else {
      task = await getVideoTask(taskId);
    }
    return Response.json({ task }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof VideoGenerationServiceError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: '无法查询视频生成状态，请稍后重试。' }, { status: 500 });
  }
}
