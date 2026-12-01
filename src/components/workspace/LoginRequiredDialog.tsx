'use client';

import { useId, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, LogIn } from 'lucide-react';
import { getLoginHref } from '@/features/auth/auth-store';
import { ElasticDialog, type DialogTrigger } from '@/components/ElasticDialog';

export function LoginRequiredDialog({ trigger, returnTo, onClose }: {
  trigger: DialogTrigger | null;
  returnTo: '/' | '/canvases';
  onClose: () => void;
}) {
  const router = useRouter();
  const loginHref = useRef<string | null>(null);
  const titleId = useId();

  return (
    <ElasticDialog trigger={trigger} aria-labelledby={titleId} className="login-required-dialog w-[calc(100%-40px)] max-w-[380px] rounded-[18px] p-6 text-[#ededf2]"
      onDismiss={onClose} onAfterClose={() => {
        onClose();
        const href = loginHref.current;
        loginHref.current = null;
        if (href) router.push(href);
      }}>
      <div className="mb-4 grid size-11 place-items-center rounded-[13px] bg-[#9b8dff]/12 text-[#b4a9ff]"><LogIn size={20} aria-hidden="true" /></div>
      <h2 id={titleId} className="text-[17px] font-semibold">请先登录账号</h2>
      <div className="mt-6 flex justify-end gap-2.5">
        <button type="button" className="login-required-secondary" onClick={onClose}>取消</button>
        <button type="button" className="login-required-primary" onClick={() => {
          loginHref.current = getLoginHref(returnTo);
          onClose();
        }}>
          前往 <ArrowRight size={15} aria-hidden="true" />
        </button>
      </div>
    </ElasticDialog>
  );
}
