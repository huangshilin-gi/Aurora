'use client';

import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { ADMIN_ACCOUNT_ID, ADMIN_PASSWORD, getLoginReturnPath, setAuthenticatedAccount } from '@/features/auth/auth-store';
import { claimLegacyCanvasesForAdmin } from '@/features/workspaces/canvas-repository';
import { LoginBrand } from './LoginBrand';

const inputClasses = 'h-[50px] w-full rounded-[11px] border-white/12 bg-[#1A1A1A] py-0 pl-[15px] pr-[58px] text-base text-[#f2f2f4] outline-none transition-[border-color,box-shadow,background-color] duration-180 placeholder:text-[#93939b] hover:border-white/20 focus:border-[#9b8dff] focus:bg-[#2a2a2a] focus:ring-[2px] focus:ring-[#9b8dff]/70 min-[1000px]:text-[14.5px]';

export function LoginForm({ paused = false }: { paused?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [showPassword, setShowPassword] = useState(false);
  const [notice, setNotice] = useState('');
  const [account, setAccount] = useState(ADMIN_ACCOUNT_ID);
  const [password, setPassword] = useState(ADMIN_PASSWORD);
  const [submitting, setSubmitting] = useState(false);
  const enterWorkbench = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    if (account.trim() !== ADMIN_ACCOUNT_ID || password !== ADMIN_PASSWORD) {
      setNotice('账号或密码错误，请检查后重试。');
      return;
    }
    setSubmitting(true);
    setNotice('');
    try {
      await claimLegacyCanvasesForAdmin();
      setAuthenticatedAccount();
      const requestedPath = new URLSearchParams(window.location.search).get('next');
      router.replace(getLoginReturnPath(requestedPath));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '登录失败，请重试。');
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[364px] flex-col">
      <LoginBrand paused={paused} />
      <h1 className="mb-2 mt-[30px] text-[27px] font-medium leading-normal tracking-[-.5px] min-[761px]:text-[30px]">欢迎回来</h1>
      <p className="text-[13.5px] text-[#9c9ca4]">登录后继续你的设计</p>
      <form className="mt-[38px]" method="post" onSubmit={enterWorkbench} noValidate>
        <div>
          <label htmlFor={`${id}-account`} className="mb-[9px] block text-[12.5px] text-[#c9c9cf]">账号</label>
          <input id={`${id}-account`} autoComplete="username" className={inputClasses} name="account" value={account} onChange={(event) => setAccount(event.target.value)} type="text" />
        </div>
        <div className="relative mt-[18px]">
          <label htmlFor={`${id}-password`} className="mb-[9px] block text-[12.5px] text-[#c9c9cf]">密码</label>
          <input id={`${id}-password`} autoComplete="current-password" className={inputClasses} name="password" value={password} onChange={(event) => setPassword(event.target.value)} type={showPassword ? 'text' : 'password'} />
          <button type="button" className="absolute bottom-[3px] right-2 grid size-11 cursor-pointer place-items-center rounded-[7px] bg-transparent p-0 text-[#9c9ca4] transition-colors  hover:text-[#9b8dff] focus-visible:outline-2 focus-visible:outline-[#9b8dff]"
            aria-label={showPassword ? '隐藏密码' : '显示密码'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>
            {showPassword ? <EyeOff size={18} strokeWidth={1.8} aria-hidden="true" /> : <Eye size={18} strokeWidth={1.8} aria-hidden="true" />}
          </button>
        </div>
        <button type="submit" disabled={submitting} className="mt-[26px] h-[52px] w-full cursor-pointer rounded-[11px] bg-[linear-gradient(135deg,#6f63f2,#9a6ce8)] text-[15px] font-medium tracking-[1px] text-white shadow-[0_12px_28px_-12px_rgba(130,105,255,.75)] transition-[filter] duration-180 hover:brightness-114 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9b8dff] active:brightness-95 disabled:cursor-wait disabled:opacity-60">{submitting ? '登录中…' : '登 录'}</button>
      </form>
      {notice ? <p role="alert" className="mt-4 text-center text-sm leading-5 text-[#ffb0b5]">{notice}</p> : null}
    </div>
  );
}
