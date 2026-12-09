'use client';

import { useEffect, useSyncExternalStore } from 'react';

const accountKey = 'aurora:account';
const authChangedEvent = 'aurora:auth-changed';
let sessionRefresh: Promise<void> | undefined;

function publishAuthenticatedAccount(account: string | null) {
  try {
    if (account) window.localStorage.setItem(accountKey, account);
    else window.localStorage.removeItem(accountKey);
  } catch {
    // The server-side session cookie remains authoritative when local storage is unavailable.
  }
  window.dispatchEvent(new Event(authChangedEvent));
}

export function getAuthenticatedAccount(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const account = window.localStorage.getItem(accountKey);
    return account && account !== 'admin' ? account : null;
  } catch {
    return null;
  }
}

export function setAuthenticatedAccount(account: string) {
  sessionRefresh = Promise.resolve();
  publishAuthenticatedAccount(account);
}

export function clearAuthenticatedAccount() {
  sessionRefresh = Promise.resolve();
  publishAuthenticatedAccount(null);
}

async function refreshAuthenticatedAccount() {
  if (sessionRefresh) return sessionRefresh;
  sessionRefresh = (async () => {
    try {
      const response = await fetch('/api/auth/session', { cache: 'no-store' });
      if (!response.ok) return;
      const result = await response.json() as { user?: { account?: unknown } | null };
      const account = typeof result.user?.account === 'string' ? result.user.account : null;
      publishAuthenticatedAccount(account);
    } catch {
      // Keep the cached account available through transient network failures.
    }
  })();
  return sessionRefresh;
}

export function subscribeToAuthentication(listener: () => void) {
  window.addEventListener(authChangedEvent, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(authChangedEvent, listener);
    window.removeEventListener('storage', listener);
  };
}

export function useAuthenticatedAccount() {
  const account = useSyncExternalStore(subscribeToAuthentication, getAuthenticatedAccount, () => undefined);
  useEffect(() => { void refreshAuthenticatedAccount(); }, []);
  return account;
}

export function getLoginHref(returnTo: string) {
  return `/login?next=${encodeURIComponent(returnTo)}`;
}

export function getLoginReturnPath(path: string | null): string {
  if (path && (['/', '/canvases', '/create', '/ai-tools'].includes(path) || /^\/canvas\/[\w-]+$/.test(path))) {
    return path === '/' ? '/canvases' : path;
  }
  return '/canvases';
}
