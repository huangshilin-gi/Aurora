import type { Metadata } from 'next';
import { LoginPage } from './LoginPage';

export const metadata: Metadata = {
  title: '登录 · Aurora',
  description: '登录 Aurora 工作台',
};

export default function Page() {
  return <LoginPage />;
}
