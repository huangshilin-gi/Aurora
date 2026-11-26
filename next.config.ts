import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  output: 'standalone',
  outputFileTracingRoot: process.cwd(),
  // initChatModel 按 provider 动态加载 adapter；外置 LangChain 由 Node 在服务端解析。
  serverExternalPackages: ['langchain'],
};

export default nextConfig;
