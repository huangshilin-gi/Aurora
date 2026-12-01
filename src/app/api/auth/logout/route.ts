import { destroySession } from '@/lib/auth';
import { databaseErrorResponse } from '@/lib/database';

export const runtime = 'nodejs';

export async function POST() {
  try {
    await destroySession();
    return Response.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
