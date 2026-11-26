'use client';

import { useSyncExternalStore } from 'react';

export const ADMIN_ACCOUNT_ID = 'admin';
export const ADMIN_PASSWORD = '123456';
const accountKey = 'aurora:account';
const authChangedEvent = 'aurora:auth-changed';

export function getAuthenticatedAccount(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(accountKey) === ADMIN_ACCOUNT_ID ? ADMIN_ACCOUNT_ID : null;
  } catch {
    return null;
  }
}

export function setAuthenticatedAccount() {
  window.localStorage.setItem(accountKey, ADMIN_ACCOUNT_ID);
  window.dispatchEvent(new Event(authChangedEvent));
}

export function clearAuthenticatedAccount() {
  window.localStorage.removeItem(accountKey);
  window.dispatchEvent(new Event(authChangedEvent));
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
  return useSyncExternalStore(subscribeToAuthentication, getAuthenticatedAccount, () => undefined);
}

export function getLoginHref(returnTo: string) {
  return `/login?next=${encodeURIComponent(returnTo)}`;
}

export function getLoginReturnPath(path: string | null): string {
  if (path && (['/', '/canvases', '/create', '/ai-tools'].includes(path) || /^\/canvas\/[\w-]+$/.test(path))) {
    return path;
  }
  return '/';
}
