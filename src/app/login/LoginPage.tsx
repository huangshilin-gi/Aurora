'use client';

import { useLayoutEffect, useState, type CSSProperties } from 'react';
import { Pause, Play } from 'lucide-react';
import { FloatingArtworkField } from '@/components/login/FloatingArtworkField';
import { LoginForm } from '@/components/login/LoginForm';
import { LoginPanelBackground } from '@/components/login/LoginPanelBackground';
import { getLoginGeometry, loginScene, type LoginGeometry } from '@/components/login/login-scene';

const sceneStyle = {
  '--login-card-width': 'min(480px, calc(35vw - 24px))',
  '--login-panel-width': `${loginScene.panelRatio * 100}vw`,
  '--login-stage-margin': 'calc((var(--login-panel-width) - var(--login-card-width)) / 2)',
  fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif',
} as CSSProperties;

export function LoginPage() {
  const [geometry, setGeometry] = useState<LoginGeometry | null>(null);
  const [paused, setPaused] = useState(false);

  useLayoutEffect(() => {
    const update = () => {
      const next = getLoginGeometry(window.innerWidth, window.innerHeight);
      setGeometry((current) => current?.width === next.width && current.height === next.height ? current : next);
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return (
    <main style={sceneStyle} className="relative isolate h-dvh overflow-x-hidden overflow-y-auto bg-[#090a12] text-[#f2f2f4] antialiased [background-image:radial-gradient(720px_520px_at_8%_6%,rgba(96,74,190,.22),transparent_70%),radial-gradient(640px_470px_at_92%_92%,rgba(38,116,160,.18),transparent_70%),radial-gradient(540px_430px_at_74%_8%,rgba(150,58,128,.14),transparent_70%)] [scrollbar-color:#9c9ca4_#1a1a1a] selection:bg-[#9b8dff]/35 selection:text-white">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0" />
      <LoginPanelBackground />
      <FloatingArtworkField geometry={geometry} paused={paused} />
      <div className="relative z-20 flex min-h-full items-center justify-center min-[1000px]:justify-end">
        <section aria-label="登录或注册" className="relative w-full max-w-[430px] shrink-0 px-6 py-14 min-[1000px]:mr-[var(--login-stage-margin)] min-[1000px]:w-[var(--login-card-width)] min-[1000px]:max-w-none min-[1000px]:px-0">
          <LoginForm paused={paused} />
        </section>
      </div>
      <button type="button" className="absolute bottom-5 left-6 z-30 hidden min-h-11 cursor-pointer items-center gap-2 rounded-lg px-3 text-xs text-[#9c9ca4] transition-colors hover:bg-white/5 hover:text-[#f2f2f4] focus-visible:outline-2 focus-visible:outline-[#9b8dff] min-[1000px]:flex motion-reduce:hidden"
        onClick={() => setPaused((value) => !value)} aria-label={paused ? '播放动画' : '暂停动画'} aria-pressed={paused}>
        {paused ? <Play size={14} aria-hidden="true" /> : <Pause size={14} aria-hidden="true" />}
        {paused ? '播放动画' : '暂停动画'}
      </button>
    </main>
  );
}
