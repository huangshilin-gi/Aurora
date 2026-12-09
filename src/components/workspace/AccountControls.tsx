'use client';

import { Keyboard, LogOut, UserRound, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { captureDialogTrigger, type DialogTrigger } from '@/components/ElasticDialog';
import { Iconfont } from '@/components/Iconfont';
import { pointsChangedEvent } from '@/features/points/balance';
import { PointsRechargeDialog } from './PointsRechargeDialog';
import styles from './AccountControls.module.css';

const shortcutSections = [
  {
    title: '通用操作',
    shortcuts: [
      { label: '打开/关闭 Agent', combinations: [['⌘', '/']] },
      { label: '撤销', combinations: [['⌘', 'Z']] },
      { label: '还原', combinations: [['⌘', '⇧', 'Z'], ['⌘', 'Y']] },
      { label: '预览视图', combinations: [['F']] },
      { label: '创建编组', combinations: [['⌘', 'G']] },
      { label: '取消编组', combinations: [['⌘', '⇧', 'G']] },
    ],
  },
  {
    title: '视图',
    shortcuts: [
      { label: '放大视图', combinations: [['⌘', '+']] },
      { label: '缩小视图', combinations: [['⌘', '−']] },
      { label: '适配画布', combinations: [['⇧', '1']] },
      { label: '缩放到 100%', combinations: [['⌘', '1']] },
      { label: '缩放至选中项', combinations: [['⇧', '2']] },
      { label: '缩放画布', combinations: [['⌘', 'scroll']] },
    ],
  },
] satisfies Array<{ title: string; shortcuts: Array<{ label: string; combinations: string[][] }> }>;

export function AccountControls({ account, onSignOut, rechargeButtonClassName }: {
  account: string;
  onSignOut: () => void;
  rechargeButtonClassName?: string;
}) {
  return <AccountPoints key={account} account={account} onSignOut={onSignOut} rechargeButtonClassName={rechargeButtonClassName} />;
}

function AccountPoints({ account, onSignOut, rechargeButtonClassName }: {
  account: string;
  onSignOut: () => void;
  rechargeButtonClassName?: string;
}) {
  const [points, setPoints] = useState<number>();
  const [rechargeTrigger, setRechargeTrigger] = useState<DialogTrigger | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsTitleId = useId();
  const accountAreaRef = useRef<HTMLDivElement>(null);
  const accountDetailsRef = useRef<HTMLDetailsElement>(null);
  const shortcutsCloseRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!shortcutsOpen) return;
    shortcutsCloseRef.current?.focus({ preventScroll: true });
    const closeOnPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !accountAreaRef.current?.contains(event.target)) setShortcutsOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setShortcutsOpen(false);
      accountDetailsRef.current?.querySelector('summary')?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', closeOnPointerDown);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnPointerDown);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [shortcutsOpen]);

  const openShortcuts = () => {
    if (accountDetailsRef.current) accountDetailsRef.current.open = false;
    setShortcutsOpen(true);
  };

  useEffect(() => {
    let request: AbortController | undefined;
    const refresh = async () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const response = await fetch('/api/points', { cache: 'no-store', signal: current.signal });
        const payload = response.ok ? await response.json() as { points: number } : null;
        if (!current.signal.aborted && payload) setPoints(payload.points);
      } catch {
        // The next focus or points update can refresh a temporarily unavailable balance.
      }
    };
    void refresh();
    window.addEventListener(pointsChangedEvent, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      request?.abort();
      window.removeEventListener(pointsChangedEvent, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);

  return (
    <>
      {rechargeButtonClassName ? <button type="button" className={rechargeButtonClassName}
        onClick={(event) => setRechargeTrigger(captureDialogTrigger(event.currentTarget))}>
        <Iconfont name="icon-48" size={14} />积分充值
      </button> : null}
      <div ref={accountAreaRef} className={styles.accountArea}>
        <button type="button" className={styles.points} title="积分充值" aria-label={`积分充值，当前积分 ${points ?? '暂不可用'}`}
          onClick={(event) => setRechargeTrigger(captureDialogTrigger(event.currentTarget))}>
          <Iconfont name="icon-jifen" size={13} />
          <span>{points ?? '—'}</span>
        </button>
        <details ref={accountDetailsRef}>
          <summary className={styles.avatar} aria-label="账号菜单">
            <UserRound size={15} aria-hidden="true" />
            <span className={styles.onlineDot} />
          </summary>
          <div className={styles.accountMenu}>
            <span className={styles.accountName}>{account}</span>
            <button type="button" aria-haspopup="dialog" aria-expanded={shortcutsOpen} onClick={openShortcuts}>
              <Keyboard size={15} aria-hidden="true" />快捷键
            </button>
            <button type="button" onClick={onSignOut}><LogOut size={15} aria-hidden="true" />退出登录</button>
          </div>
        </details>
        {shortcutsOpen ? <section className={styles.shortcutsPanel} aria-labelledby={shortcutsTitleId} role="dialog" aria-modal="false">
          <header className={styles.shortcutsHeader}>
            <h2 id={shortcutsTitleId}>快捷键</h2>
            <button ref={shortcutsCloseRef} type="button" onClick={() => {
              setShortcutsOpen(false);
              accountDetailsRef.current?.querySelector('summary')?.focus({ preventScroll: true });
            }} aria-label="关闭快捷键面板" title="关闭">
              <X size={18} aria-hidden="true" />
            </button>
          </header>
          <div className={styles.shortcutSections}>
            {shortcutSections.map((section) => <section key={section.title} className={styles.shortcutSection} aria-label={section.title}>
              <h3>{section.title}</h3>
              <div>
                {section.shortcuts.map(({ label, combinations }) => <div key={label} className={styles.shortcutRow}>
                  <span>{label}</span>
                  <span className={styles.shortcutBindings} aria-label={combinations.map((keys) => keys.join(' ')).join(' 或 ')}>
                    {combinations.map((keys, index) => <span key={keys.join('-')} className={styles.shortcutCombination}>
                      {index > 0 ? <span className={styles.shortcutAlternative} aria-hidden="true">|</span> : null}
                      {keys.map((key, keyIndex) => <kbd key={`${key}-${keyIndex}`}>{key}</kbd>)}
                    </span>)}
                  </span>
                </div>)}
              </div>
            </section>)}
          </div>
        </section> : null}
      </div>
      <PointsRechargeDialog trigger={rechargeTrigger} points={points} onClose={() => setRechargeTrigger(null)} />
    </>
  );
}
