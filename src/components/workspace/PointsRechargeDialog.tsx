'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import styles from './PointsRechargeDialog.module.css';

const plans = [
  { points: 500, price: '¥ 30' },
  { points: 1200, price: '¥ 60' },
  { points: 3000, price: '¥ 128' },
];

export function PointsRechargeDialog({ open, points, onClose }: {
  open: boolean;
  points: number;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState('');
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setNotice('');
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <div className={styles.heading}>
        <div>
          <h2 id={titleId}>积分充值</h2>
          <p id={descriptionId}>当前积分 {points} · 积分用于生成图片、视频与画布能力</p>
        </div>
        <button type="button" className={styles.iconButton} aria-label="关闭积分充值" onClick={onClose}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>
      <div className={styles.plans}>
        {plans.map((plan) => (
          <button key={plan.points} type="button" className={styles.plan} onClick={() => setNotice('演示环境，支付流程未接入')}>
            <strong>{plan.points}</strong>
            <span>积分</span>
            <em>{plan.price}</em>
          </button>
        ))}
      </div>
      {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
      <button type="button" className={styles.dismiss} autoFocus onClick={onClose}>暂不充值</button>
    </dialog>
  );
}
