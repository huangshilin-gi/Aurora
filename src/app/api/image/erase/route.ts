import { requirePointsUser } from '@/lib/points';

export async function POST() {
  const user = await requirePointsUser();
  if (user instanceof Response) return user;

  return Response.json({ error: '模型暂停使用！等待管理员启用' }, { status: 503 });
}
