import type { Metadata } from 'next';
import Script from 'next/script';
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
        <Script src="https://at.alicdn.com/t/c/font_5256892_msc9ooeisyn.js" strategy="afterInteractive" />
      </body>
    </html>
  );
}
