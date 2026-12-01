'use client';

import { LogOut, UserRound } from 'lucide-react';
import { useEffect, useState } from 'react';
import { captureDialogTrigger, type DialogTrigger } from '@/components/ElasticDialog';
import { Iconfont } from '@/components/Iconfont';
import { pointsChangedEvent } from '@/features/points/balance';
import { PointsRechargeDialog } from './PointsRechargeDialog';
import styles from './AccountControls.module.css';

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
      <div className={styles.accountArea}>
        <button type="button" className={styles.points} title="积分充值" aria-label={`积分充值，当前积分 ${points ?? '暂不可用'}`}
          onClick={(event) => setRechargeTrigger(captureDialogTrigger(event.currentTarget))}>
          <Iconfont name="icon-jifen" size={15} />
          <span>{points ?? '—'}</span>
        </button>
        <details>
          <summary className={styles.avatar} aria-label="账号菜单">
            <UserRound size={17} aria-hidden="true" />
            <span className={styles.onlineDot} />
          </summary>
          <div className={styles.accountMenu}>
            <span className={styles.accountName}>{account}</span>
            <button type="button" onClick={onSignOut}><LogOut size={15} aria-hidden="true" />退出登录</button>
          </div>
        </details>
      </div>
      <PointsRechargeDialog trigger={rechargeTrigger} points={points} onClose={() => setRechargeTrigger(null)} />
    </>
  );
}
