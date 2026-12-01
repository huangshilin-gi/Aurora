import { getCurrentUser } from '@/lib/auth';
import { databaseErrorResponse } from '@/lib/database';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const user = await getCurrentUser();
    return Response.json({ user }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return databaseErrorResponse(error);
  }
}
