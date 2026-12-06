'use client';

import Link from 'next/link';
import { ArrowLeft, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CanvasEditor } from '@/components/canvas/CanvasEditor';
import { CanvasMediaSession, describeStorageError, loadCanvas } from '@/features/workspaces/canvas-repository';
import { getLoginHref, useAuthenticatedAccount } from '@/features/auth/auth-store';
import type { CanvasDocument } from '@/features/workspaces/types';
import type { AgentChatModelOption } from '@/lib/agent-models';

export function CanvasWorkspace({ canvasId, chatModels }: { canvasId: string; chatModels: AgentChatModelOption[] }) {
  const router = useRouter();
  const account = useAuthenticatedAccount();
  const [loaded, setLoaded] = useState<{ canvas: CanvasDocument; mediaSession: CanvasMediaSession } | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (account === undefined) return;
    if (!account) {
      setLoaded(null);
      router.replace(getLoginHref(`/canvas/${canvasId}`));
      return;
    }
    let active = true;
    const mediaSession = new CanvasMediaSession();
    setError('');
    void loadCanvas(canvasId, mediaSession).then((canvas) => {
      if (!active) { mediaSession.dispose(); return; }
      if (!canvas) { setError('找不到这张画布，请返回工作台新建画布。'); return; }
      setLoaded({ canvas, mediaSession });
    }).catch((cause: unknown) => { if (active) setError(describeStorageError(cause)); });
    return () => { active = false; mediaSession.dispose(); };
  }, [account, canvasId, attempt, router]);

  if (account && loaded) return <CanvasEditor key={canvasId} account={account} initialCanvas={loaded.canvas} mediaSession={loaded.mediaSession} chatModels={chatModels} />;
  return (
    <main className="workbench flex min-h-dvh flex-col items-center justify-center gap-5 bg-canvas px-6 text-center text-ink">
      {error ? <>
        <h1 className="text-xl font-semibold">暂时无法打开画布</h1>
        <p role="alert" className="max-w-md text-sm leading-6 text-secondary">{error}</p>
        <div className="flex gap-3"><Link className="workspace-secondary" href="/canvases"><ArrowLeft size={16} aria-hidden="true" />返回画布</Link><button className="workspace-secondary" onClick={() => setAttempt((value) => value + 1)}>重试</button></div>
      </> : <p role="status" className="flex items-center gap-3 text-sm text-secondary"><LoaderCircle size={18} className="animate-spin" aria-hidden="true" />正在打开画布…</p>}
    </main>
  );
}
