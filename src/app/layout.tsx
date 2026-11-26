import type { Metadata } from 'next';
import '@xyflow/react/dist/style.css';
import { CreationSessionProvider } from '@/features/creation/CreationSession';
import './globals.css';

export const metadata: Metadata = {
  title: 'Aurora · Infinite Canvas',
  description: 'AI workflow editor with an infinite canvas',
  icons: { icon: '/brand/ai-assistant-still.svg' },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" className="scheme-dark">
      <body className="min-h-screen overflow-hidden bg-canvas font-sans text-ink">
        <CreationSessionProvider>{children}</CreationSessionProvider>
      </body>
    </html>
  );
}
