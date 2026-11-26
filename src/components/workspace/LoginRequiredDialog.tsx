'use client';

import { useEffect, useId, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, LogIn } from 'lucide-react';
import { getLoginHref } from '@/features/auth/auth-store';

export function LoginRequiredDialog({ open, returnTo, onClose }: {
  open: boolean;
  returnTo: '/' | '/canvases';
  onClose: () => void;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} className="login-required-dialog m-auto w-[calc(100%-40px)] max-w-[380px] rounded-[18px] p-6 text-[#ededf2]"
      onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="mb-4 grid size-11 place-items-center rounded-[13px] bg-[#9b8dff]/12 text-[#b4a9ff]"><LogIn size={20} aria-hidden="true" /></div>
      <h2 id={titleId} className="text-[17px] font-semibold">请先登录账号</h2>
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" className="login-required-secondary" onClick={onClose}>取消</button>
        <button type="button" className="login-required-primary" onClick={() => {
          onClose();
          router.push(getLoginHref(returnTo));
        }}>
          前往 <ArrowRight size={15} aria-hidden="true" />
        </button>
      </div>
    </dialog>
  );
}
