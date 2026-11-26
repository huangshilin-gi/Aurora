'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { CircleDollarSign, Coins, LogIn, LogOut, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, PenLine, Sparkles, UserRound } from 'lucide-react';
import { clearAuthenticatedAccount, getLoginHref, useAuthenticatedAccount } from '@/features/auth/auth-store';
import { PointsRechargeDialog } from './PointsRechargeDialog';
import styles from './AppShell.module.css';

const demoPointsBalance = 101;

const navigation = [
  { href: '/create', label: '创作', Icon: PenLine },
  { href: '/canvases', label: '画布', Icon: PanelsTopLeft },
  { href: '/ai-tools', label: 'AI 工具', Icon: Sparkles },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const account = useAuthenticatedAccount();
  const [collapsed, setCollapsed] = useState(false);
  const [rechargeOpen, setRechargeOpen] = useState(false);
  const [pointerInsidePage, setPointerInsidePage] = useState(false);
  const [scrollbarFocused, setScrollbarFocused] = useState(false);
  const [scrollbarDragging, setScrollbarDragging] = useState(false);
  const [scrollable, setScrollable] = useState(false);
  const mainFrameRef = useRef<HTMLDivElement>(null);
  const pageContentRef = useRef<HTMLDivElement>(null);
  const scrollbarRef = useRef<HTMLDivElement>(null);
  const scrollbarThumbRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{ pointerY: number; scrollTop: number } | null>(null);

  const signOut = () => {
    clearAuthenticatedAccount();
    router.replace('/');
  };

  useEffect(() => {
    const scroller = mainFrameRef.current;
    const track = scrollbarRef.current;
    const thumb = scrollbarThumbRef.current;
    const content = pageContentRef.current;
    if (!scroller || !track || !thumb || !content) return;

    const updateScrollbar = () => {
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const trackHeight = track.clientHeight;
      const canScroll = maxScroll > 0 && trackHeight > 0;
      setScrollable((current) => current === canScroll ? current : canScroll);
      track.dataset.scrollable = String(canScroll);
      track.setAttribute('aria-valuemax', String(Math.ceil(maxScroll)));
      track.setAttribute('aria-valuenow', String(Math.ceil(scroller.scrollTop)));

      if (!canScroll) {
        thumb.style.height = '0px';
        thumb.style.transform = 'translateY(0)';
        return;
      }

      const thumbHeight = Math.min(trackHeight, Math.max(28, trackHeight * scroller.clientHeight / scroller.scrollHeight));
      const thumbTravel = trackHeight - thumbHeight;
      const thumbTop = maxScroll > 0 ? thumbTravel * scroller.scrollTop / maxScroll : 0;
      thumb.style.height = `${thumbHeight}px`;
      thumb.style.transform = `translateY(${thumbTop}px)`;
    };

    updateScrollbar();
    scroller.addEventListener('scroll', updateScrollbar, { passive: true });
    const resizeObserver = new ResizeObserver(updateScrollbar);
    resizeObserver.observe(scroller);
    resizeObserver.observe(content);

    return () => {
      scroller.removeEventListener('scroll', updateScrollbar);
      resizeObserver.disconnect();
    };
  }, []);

  const handleScrollbarPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const scroller = mainFrameRef.current;
    const track = scrollbarRef.current;
    const thumb = scrollbarThumbRef.current;
    if (!scroller || !track || !thumb) return;

    if (event.target !== thumb) {
      const thumbBounds = thumb.getBoundingClientRect();
      scroller.scrollTop += event.clientY < thumbBounds.top ? -scroller.clientHeight * .85 : scroller.clientHeight * .85;
      return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = { pointerY: event.clientY, scrollTop: scroller.scrollTop };
    setScrollbarDragging(true);
  };

  const handleScrollbarPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    const scroller = mainFrameRef.current;
    const track = scrollbarRef.current;
    const thumb = scrollbarThumbRef.current;
    if (!start || !scroller || !track || !thumb) return;

    const thumbTravel = track.clientHeight - thumb.clientHeight;
    const scrollRange = scroller.scrollHeight - scroller.clientHeight;
    if (thumbTravel > 0 && scrollRange > 0) {
      scroller.scrollTop = start.scrollTop + (event.clientY - start.pointerY) * scrollRange / thumbTravel;
    }
  };

  const stopScrollbarDrag = () => {
    dragStartRef.current = null;
    setScrollbarDragging(false);
  };

  const handleScrollbarKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const scroller = mainFrameRef.current;
    if (!scroller) return;

    const pageStep = scroller.clientHeight * .9;
    const keyScroll: Record<string, number> = {
      ArrowDown: scroller.scrollTop + 40,
      ArrowUp: scroller.scrollTop - 40,
      PageDown: scroller.scrollTop + pageStep,
      PageUp: scroller.scrollTop - pageStep,
      Home: 0,
      End: scroller.scrollHeight,
    };
    if (event.key in keyScroll) {
      event.preventDefault();
      scroller.scrollTop = keyScroll[event.key];
    }
  };

  return (
    <div className={`${styles.root} ${collapsed ? styles.collapsed : ''}`}>
      <aside className={styles.sidebar}>
        <div className={styles.brandRow}>
          <Link href="/" className={styles.brand} aria-label="Aurora 首页">
            <Image className={styles.brandMark} src="/brand/ai-assistant-still.svg" alt="" width={32} height={32} unoptimized />
            <span className={styles.brandName}>Aurora</span>
          </Link>
          <button type="button" className={styles.collapseButton} aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'} aria-expanded={!collapsed} onClick={() => setCollapsed((value) => !value)}>
            {collapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          </button>
        </div>

        <nav className={styles.navigation} aria-label="主导航">
          {navigation.map(({ href, label, Icon }) => {
            const active = pathname === href || (pathname === '/' && href === '/canvases');
            return (
              <Link key={href} href={href} className={`${styles.navItem} ${active ? styles.navActive : ''}`} aria-current={active ? 'page' : undefined} aria-label={label} title={label}>
                <Icon size={17} strokeWidth={1.7} aria-hidden="true" />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
      </aside>

      <div
        ref={mainFrameRef}
        id="workspace-scroll-area"
        className={styles.mainFrame}
        data-scrollbar-visible={pointerInsidePage || scrollbarFocused || scrollbarDragging}
        onPointerEnter={(event) => { if (event.pointerType === 'mouse') setPointerInsidePage(true); }}
        onPointerLeave={(event) => { if (event.pointerType === 'mouse') setPointerInsidePage(false); }}
      >
        <header className={styles.topbar}>
          <div className={styles.headerControls}>
            {account ? (
              <>
                <button type="button" className={styles.rechargeButton} onClick={() => setRechargeOpen(true)}>
                  <CircleDollarSign size={14} strokeWidth={1.8} aria-hidden="true" />积分充值
                </button>
                <div className={styles.points} title="当前积分" aria-label={`当前积分 ${demoPointsBalance}`}>
                  <Coins size={15} strokeWidth={1.7} aria-hidden="true" />
                  <span>{demoPointsBalance}</span>
                </div>
              </>
            ) : null}
            <div className={styles.accountArea}>
            {account ? (
              <details className={styles.accountMenuWrap} key={pathname}>
                <summary className={styles.avatar} aria-label="账号菜单">
                  <UserRound size={17} aria-hidden="true" />
                  <span className={styles.onlineDot} />
                </summary>
                <div className={styles.accountMenu}>
                  <span className={styles.accountName}>{account}</span>
                  <button type="button" onClick={signOut}><LogOut size={15} aria-hidden="true" />退出登录</button>
                </div>
              </details>
            ) : (
              <Link className={styles.loginLink} href={getLoginHref(pathname)}><LogIn size={15} aria-hidden="true" />Go登录</Link>
            )}
            </div>
          </div>
        </header>
        <div ref={pageContentRef} className={styles.pageContent}>{children}</div>
        <div
          ref={scrollbarRef}
          className={styles.scrollbarTrack}
          data-scrollable={scrollable}
          role="scrollbar"
          aria-label="页面滚动条"
          aria-controls="workspace-scroll-area"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuenow={0}
          aria-valuemax={0}
          tabIndex={scrollable ? 0 : -1}
          onPointerDown={handleScrollbarPointerDown}
          onPointerMove={handleScrollbarPointerMove}
          onPointerUp={stopScrollbarDrag}
          onPointerCancel={stopScrollbarDrag}
          onFocus={() => setScrollbarFocused(true)}
          onBlur={() => setScrollbarFocused(false)}
          onKeyDown={handleScrollbarKeyDown}
        >
          <div ref={scrollbarThumbRef} className={styles.scrollbarThumb} />
        </div>
      </div>
      <PointsRechargeDialog open={rechargeOpen && Boolean(account)} points={demoPointsBalance} onClose={() => setRechargeOpen(false)} />
    </div>
  );
}

