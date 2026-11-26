import { getPublicVideoProviderConfig } from '@/features/video-generation/config';

export const runtime = 'nodejs';

// Only return public readiness information; never expose the API key or base URL.
export async function GET() {
  return Response.json(getPublicVideoProviderConfig(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
