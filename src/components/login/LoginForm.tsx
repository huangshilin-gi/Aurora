'use client';

import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { getLoginReturnPath, setAuthenticatedAccount } from '@/features/auth/auth-store';
import { LoginBrand } from './LoginBrand';

const inputClasses = 'h-[50px] w-full rounded-[11px] border-white/12 bg-[#1A1A1A] py-0 pl-[15px] pr-[58px] text-base text-[#f2f2f4] outline-none transition-[border-color,box-shadow,background-color] duration-180 placeholder:text-[#93939b] hover:border-white/20 focus:border-[#9b8dff] focus:bg-[#2a2a2a] focus:ring-[2px] focus:ring-[#9b8dff]/70 min-[1000px]:text-[14.5px]';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const passwordPattern = /^[A-Za-z0-9]{8,128}$/;

export function LoginForm({ paused = false }: { paused?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [showPassword, setShowPassword] = useState(false);
  const [notice, setNotice] = useState('');
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [invitationCode, setInvitationCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submitCredentials = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const normalizedAccount = account.trim().toLowerCase();
    if (normalizedAccount.length > 254 || !emailPattern.test(normalizedAccount)) {
      setNotice('请输入有效的邮箱地址。');
      return;
    }
    if (mode === 'register' && (!passwordPattern.test(password) || !/[A-Za-z]/.test(password))) {
      setNotice('密码须为至少 8 位的英文字母和数字组合，并包含至少一个英文字母。');
      return;
    }
    if (mode === 'register' && !invitationCode.trim()) {
      setNotice('请输入邀请码。');
      return;
    }

    setSubmitting(true);
    setNotice('');
    try {
      const response = await fetch(`/api/auth/${mode === 'register' ? 'register' : 'login'}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ account: normalizedAccount, password, invitationCode }),
      });
      const result = await response.json() as { user?: { account?: string }; error?: string };
      if (!response.ok || !result.user?.account) throw new Error(result.error || '登录失败，请重试。');

      setAuthenticatedAccount(result.user.account);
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
      <h1 className="mb-2 mt-[30px] text-[27px] font-medium leading-normal tracking-[-.5px] min-[761px]:text-[30px]">{mode === 'register' ? '创建账号' : '欢迎回来'}</h1>
      <p className="text-[13.5px] text-[#9c9ca4]">{mode === 'register' ? '注册后开始使用 Aurora' : '登录后继续你的设计'}</p>
      <form className="mt-[38px]" method="post" onSubmit={submitCredentials} noValidate>
        <div>
          <label htmlFor={`${id}-account`} className="mb-[9px] block text-[12.5px] text-[#c9c9cf]">邮箱</label>
          <input id={`${id}-account`} autoComplete="email" autoCapitalize="off" spellCheck={false} maxLength={254} className={inputClasses} name="account" value={account} onChange={(event) => setAccount(event.target.value)} type="email" required />
        </div>
        <div className="relative mt-[18px]">
          <label htmlFor={`${id}-password`} className="mb-[9px] block text-[12.5px] text-[#c9c9cf]">密码</label>
          <input id={`${id}-password`} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} minLength={mode === 'register' ? 8 : undefined} maxLength={128} pattern={mode === 'register' ? '[A-Za-z0-9]{8,128}' : undefined} className={inputClasses} name="password" value={password} onChange={(event) => setPassword(event.target.value)} type={showPassword ? 'text' : 'password'} required />
          <button type="button" className="absolute bottom-[3px] right-2 grid size-11 cursor-pointer place-items-center rounded-[7px] bg-transparent p-0 text-[#9c9ca4] transition-colors  hover:text-[#9b8dff] focus-visible:outline-2 focus-visible:outline-[#9b8dff]"
            aria-label={showPassword ? '隐藏密码' : '显示密码'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>
            {showPassword ? <EyeOff size={18} strokeWidth={1.8} aria-hidden="true" /> : <Eye size={18} strokeWidth={1.8} aria-hidden="true" />}
          </button>
        </div>
        {mode === 'register' ? <p className="mt-2 text-[11.5px] leading-5 text-[#898993]">至少 8 位，仅使用英文字母和数字，并包含至少一个英文字母。</p> : null}
        {mode === 'register' ? (
          <div className="mt-[18px]">
            <label htmlFor={`${id}-invitation`} className="mb-[9px] block text-[12.5px] text-[#c9c9cf]">邀请码</label>
            <input id={`${id}-invitation`} autoComplete="off" inputMode="numeric" maxLength={32} className={`${inputClasses} pr-[15px]`} name="invitationCode" value={invitationCode} onChange={(event) => setInvitationCode(event.target.value)} required />
          </div>
        ) : null}
        <button type="submit" disabled={submitting} className="mt-[26px] h-[52px] w-full cursor-pointer rounded-[11px] bg-[linear-gradient(135deg,#6f63f2,#9a6ce8)] text-[15px] font-medium tracking-[1px] text-white shadow-[0_12px_28px_-12px_rgba(130,105,255,.75)] transition-[filter] duration-180 hover:brightness-114 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9b8dff] active:brightness-95 disabled:cursor-wait disabled:opacity-60">{submitting ? (mode === 'register' ? '注册中…' : '登录中…') : mode === 'register' ? '创 建 账 号' : '登 录'}</button>
      </form>
      {notice ? <p role="alert" className="mt-4 text-center text-sm leading-5 text-[#ffb0b5]">{notice}</p> : null}
      <p className="mt-5 text-center text-[13px] text-[#9c9ca4]">
        {mode === 'register' ? '已有账号？' : '还没有账号？'}
        <button type="button" className="ml-1 cursor-pointer text-[#b8a9ff] transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-[#9b8dff]" onClick={() => {
          setMode((current) => current === 'login' ? 'register' : 'login');
          setNotice('');
        }}>{mode === 'register' ? '立即登录' : '注册账号'}</button>
      </p>
    </div>
  );
}
