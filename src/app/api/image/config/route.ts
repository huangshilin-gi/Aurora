import { getPublicImageProviderConfig } from '@/features/image-generation/config';

export const runtime = 'nodejs';

// 只返回可公开展示的 provider/model 状态，不将密钥或服务地址发送到浏览器。
export async function GET() {
  return Response.json(getPublicImageProviderConfig(), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
