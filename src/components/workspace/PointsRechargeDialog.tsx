'use client';

import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import { ElasticDialog, type DialogTrigger } from '@/components/ElasticDialog';
import { fetchWithPointsUpdate } from '@/features/points/balance';
import { redeemedPoints } from '@/features/points/pricing';
import styles from './PointsRechargeDialog.module.css';

export function PointsRechargeDialog({ trigger, points, onClose }: {
  trigger: DialogTrigger | null;
  points: number | undefined;
  onClose: () => void;
}) {
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const titleId = useId();
  const inputId = useId();
  const noticeId = useId();

  useLayoutEffect(() => {
    if (!trigger) return;
    setCode('');
    setNotice(undefined);
  }, [trigger]);

  const redeem = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || !code.trim()) return;
    submitting.current = true;
    setPending(true);
    setNotice(undefined);
    try {
      const response = await fetchWithPointsUpdate('/api/points', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || '兑换失败，请稍后重试。');
      }
      setCode('');
      setNotice({ text: `已兑换 ${redeemedPoints} 积分` });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : '兑换失败，请稍后重试。', error: true });
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <ElasticDialog
      trigger={trigger}
      className={styles.dialog}
      aria-labelledby={titleId}
      onDismiss={onClose}
      dismissDisabled={pending}
      backdrop="recharge"
    >
      <div className={styles.heading}>
        <div>
          <h2 id={titleId}>积分充值</h2>
          <p>当前积分 {points ?? '—'}</p>
        </div>
        <button type="button" className={styles.iconButton} aria-label="关闭积分充值" disabled={pending} onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <form className={styles.form} onSubmit={redeem}>
        <label htmlFor={inputId}>兑换码</label>
        <input id={inputId} data-dialog-focus required inputMode="numeric" autoComplete="off" maxLength={5}
          value={code} readOnly={pending} aria-invalid={notice?.error || undefined} aria-describedby={notice ? noticeId : undefined}
          onChange={(event) => { setCode(event.target.value); setNotice(undefined); }} />
        {notice ? <p id={noticeId} className={styles.notice} data-error={Boolean(notice.error)} role={notice.error ? 'alert' : 'status'}>{notice.text}</p> : null}
        <button type="submit" className={styles.redeem} disabled={pending || !code.trim()}>{pending ? '兑换中…' : `兑换 ${redeemedPoints} 积分`}</button>
      </form>
    </ElasticDialog>
  );
}
