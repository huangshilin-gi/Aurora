import type { Metadata } from 'next';
import { LoginPage } from './LoginPage';

export const metadata: Metadata = {
  title: '登录或注册 · Aurora',
  description: '登录或注册 Aurora 工作台',
};

export default function Page() {
  return <LoginPage />;
}
