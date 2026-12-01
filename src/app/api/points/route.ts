import { redeemedPoints } from '@/features/points/pricing';
import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse } from '@/lib/database';
import { isRecord } from '@/lib/database-records';
import { changePoints, getPoints } from '@/lib/points';

export const runtime = 'nodejs';

const redemptionCode = '66666';
const responseHeaders = { 'Cache-Control': 'no-store' };

export async function GET() {
  try {
    const user = await getCurrentUser();
    const points = user && await getPoints(user.id);
    if (points == null) return Response.json({ error: '请先登录后查看积分。' }, { status: 401 });
    return Response.json({ points }, { headers: responseHeaders });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!isRecord(body) || typeof body.code !== 'string' || body.code.trim() !== redemptionCode) {
    return Response.json({ error: '兑换码不正确。' }, { status: 400 });
  }

  try {
    const user = await getCurrentUser();
    const points = user && await changePoints(user.id, redeemedPoints);
    if (points == null) return Response.json({ error: '请先登录后兑换积分。' }, { status: 401 });
    return Response.json({ points }, { headers: responseHeaders });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
