'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Ellipsis, LoaderCircle, Search } from 'lucide-react';
import { captureDialogTrigger, ElasticDialog, type DialogTrigger } from '@/components/ElasticDialog';
import { Iconfont } from '@/components/Iconfont';
import { getLoginHref, useAuthenticatedAccount } from '@/features/auth/auth-store';
import { createCanvas, deleteCanvas, describeStorageError, duplicateCanvas, getCanvasRevision, listCanvases, subscribeToCanvasChanges } from '@/features/workspaces/canvas-repository';
import type { CanvasSummary } from '@/features/workspaces/types';
import { CanvasPreview } from './CanvasPreview';
import { LoginRequiredDialog } from './LoginRequiredDialog';
import { WorkbenchHero } from './WorkbenchHero';
import styles from './Workbench.module.css';

const dateFormatter = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function Workbench() {
  const router = useRouter();
  const returnTo = usePathname() === '/canvases' ? '/canvases' : '/';
  const account = useAuthenticatedAccount();
  const [canvases, setCanvases] = useState<CanvasSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [action, setAction] = useState<{ id: string; type: 'copy' | 'delete' } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CanvasSummary | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const mutationLock = useRef(false);
  const creatingLock = useRef(false);
  const [deleteTrigger, setDeleteTrigger] = useState<DialogTrigger | null>(null);
  const deleted = useRef(false);
  const canvasHeading = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [loginTrigger, setLoginTrigger] = useState<DialogTrigger | null>(null);
  const storageRevision = useSyncExternalStore(subscribeToCanvasChanges, getCanvasRevision, () => 0);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!account) {
        setCanvases([]);
        setLoading(false);
        setError('');
        return;
      }
      setLoading(true);
      try {
        const result = await listCanvases(true);
        if (active) { setCanvases(result); setError(''); }
      } catch (cause) {
        if (active) setError(describeStorageError(cause));
      } finally {
        if (active) setLoading(false);
      }
    };
    void refresh();
    const refreshWhenVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('popstate', refresh);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('popstate', refresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [account, reloadKey, storageRevision]);

  useEffect(() => {
    const closeCanvasMenusOnOutsideClick = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;

      document.querySelectorAll<HTMLDetailsElement>(`details.${styles.cardActions}[open]`).forEach((menu) => {
        if (!menu.contains(target)) menu.open = false;
      });
    };

    document.addEventListener('pointerdown', closeCanvasMenusOnOutsideClick);
    return () => document.removeEventListener('pointerdown', closeCanvasMenusOnOutsideClick);
  }, []);

  const handleCreate = async (trigger: DialogTrigger) => {
    if (!account) { setLoginTrigger(trigger); return; }
    if (creatingLock.current || mutationLock.current) return;
    creatingLock.current = true;
    setCreating(true);
    setActionError('');
    try {
      const canvas = await createCanvas();
      creatingLock.current = false;
      setCreating(false);
      router.push(`/canvas/${canvas.id}`);
    } catch (cause) {
      setActionError(describeStorageError(cause));
      creatingLock.current = false;
      setCreating(false);
    }
  };

  const handleCopy = async (canvas: CanvasSummary) => {
    if (mutationLock.current || creatingLock.current) return;
    mutationLock.current = true;
    setAction({ id: canvas.id, type: 'copy' });
    setActionError('');
    setNotice('');
    try {
      const copy = await duplicateCanvas(canvas.id);
      setCanvases((current) => [copy, ...current.filter((item) => item.id !== copy.id)]);
      setNotice(`已创建「${copy.title}」`);
    } catch (cause) {
      setActionError(describeStorageError(cause));
    } finally {
      mutationLock.current = false;
      setAction(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || mutationLock.current) return;
    mutationLock.current = true;
    setAction({ id: deleteTarget.id, type: 'delete' });
    setDeleteError('');
    setNotice('');
    try {
      await deleteCanvas(deleteTarget.id);
      setCanvases((current) => current.filter((item) => item.id !== deleteTarget.id));
      setNotice(`已删除「${deleteTarget.title}」`);
      deleted.current = true;
      setDeleteTrigger(null);
    } catch (cause) {
      setDeleteError(describeStorageError(cause));
    } finally {
      mutationLock.current = false;
      setAction(null);
    }
  };

  // The API already scopes summaries to the authenticated user. The database owner
  // key is an internal user id, so it must not be compared with the cached account email.
  const ownedCanvases = account ? canvases : [];
  const filtered = ownedCanvases.filter((canvas) => canvas.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  return (
    <main className={styles.inner}>
        <WorkbenchHero busy={creating} onCreate={(trigger) => { void handleCreate(trigger); }} />

        {error || actionError ? (
          <div role="alert" className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#1c1c21] p-4 text-sm">
            <p>{actionError || error}</p>
            {error ? <button className="workspace-secondary" onClick={() => { setLoading(true); setReloadKey((key) => key + 1); }}>重新读取</button> : null}
          </div>
        ) : null}

        <section className={styles.recent} aria-labelledby="canvases-heading">
          <div className={`${styles.recentHeader} flex-wrap gap-3`}>
            <h2 ref={canvasHeading} tabIndex={-1} id="canvases-heading">
              我的画布
              {account ? <span className="ml-2 tabular-nums text-muted">{ownedCanvases.length}</span> : null}
            </h2>
            <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-2">
            {ownedCanvases.length > 0 ? (
              <label className="flex h-10 w-full items-center gap-2 rounded-[10px] border border-white/10 bg-[#1B1B1B] px-3 focus-within:border-[#9b8dff] sm:w-60">
                <Search size={16} className="text-muted" aria-hidden="true" />
                <input aria-label="搜索画布" placeholder="搜索画布" value={query} onChange={(event) => setQuery(event.target.value)} className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted" />
              </label>
            ) : null}
            </div>
          </div>
          {account === undefined || (account && loading) ? (
            <p role="status" className={styles.status}><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />正在读取画布…</p>
          ) : !account ? (
            <div className={styles.emptyState}>
              <Iconfont name="icon-huabu" size={25} />
              <Link className="text-[#c4bbff] hover:underline" href={getLoginHref(returnTo)}>登录后查看画布</Link>
            </div>
          ) : !ownedCanvases.length ? (
            <p className={styles.emptyState}><Iconfont name="icon-huabu" size={25} />{error ? '暂时无法读取画布' : '暂无画布'}</p>
          ) : !filtered.length ? (
            <div className="py-20 text-center"><p className="text-secondary">没有找到“{query}”相关的画布</p><button className="workspace-secondary mx-auto mt-5" onClick={() => setQuery('')}>清除搜索</button></div>
          ) : (
            <ul className={styles.cards}>
              {filtered.map((canvas) => (
                <li key={canvas.id} className={styles.canvasCard}>
                  <Link href={`/canvas/${canvas.id}`} prefetch={false} className={styles.card}>
                    <div className={styles.cardMedia}>
                      <CanvasPreview preview={canvas.preview} previewMedia={canvas.previewMedia} />
                    </div>
                    <div className={styles.cardText}>
                      <h3 className={styles.cardName} title={canvas.title}>{canvas.title}</h3>
                      <div className={styles.cardTime}>
                        <time dateTime={new Date(canvas.updatedAt).toISOString()}>编辑于 {dateFormatter.format(canvas.updatedAt)}</time>
                      </div>
                    </div>
                  </Link>
                  <details className={styles.cardActions}>
                    <summary aria-label={`「${canvas.title}」的更多操作`}><Ellipsis size={19} aria-hidden="true" /></summary>
                    <div>
                      <button type="button" disabled={action !== null || creating} onClick={(event) => {
                        event.currentTarget.closest('details')?.removeAttribute('open');
                        void handleCopy(canvas);
                      }}>
                        {action?.id === canvas.id && action.type === 'copy' ? '正在复制…' : '复制画布'}
                      </button>
                      <button type="button" disabled={action !== null || creating} onClick={(event) => {
                        const menu = event.currentTarget.closest('details');
                        setDeleteTrigger(captureDialogTrigger(event.currentTarget, menu?.querySelector('summary') ?? event.currentTarget));
                        menu?.removeAttribute('open');
                        setDeleteError('');
                        setDeleteTarget(canvas);
                      }}>
                        删除画布
                      </button>
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </section>
        <p role="status" className="mt-6 min-h-5 text-sm text-secondary">{notice}</p>
      <ElasticDialog trigger={account ? deleteTrigger : null} aria-labelledby="delete-canvas-title" aria-describedby="delete-canvas-description"
        className={`workspace-delete-dialog ${styles.dialog} w-[calc(100%-48px)] max-w-md rounded-2xl p-6 text-ink`}
        dismissDisabled={action !== null} onDismiss={() => setDeleteTrigger(null)} onAfterClose={() => {
          setDeleteTarget(null);
          setDeleteTrigger(null);
          if (deleted.current) {
            deleted.current = false;
            canvasHeading.current?.focus({ preventScroll: true });
          }
        }}>
        <h2 id="delete-canvas-title" className="text-xl font-semibold">删除画布？</h2>
        <p id="delete-canvas-description" className="mt-3 break-words text-sm leading-6 text-secondary">「{deleteTarget?.title}」将被删除，此操作无法撤销。</p>
        {deleteError ? <p role="alert" className="mt-4 text-sm text-danger">{deleteError}</p> : null}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" data-dialog-focus className="workspace-secondary" disabled={action !== null} onClick={() => setDeleteTrigger(null)}>取消</button>
          <button type="button" className="workspace-primary workspace-delete-button" disabled={action !== null} onClick={() => { void handleDelete(); }}>
            {action?.type === 'delete' ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Iconfont name="icon-shanchu" size={16} />}
            {action?.type === 'delete' ? '正在删除…' : '确认删除'}
          </button>
        </div>
      </ElasticDialog>
      <LoginRequiredDialog trigger={!account ? loginTrigger : null} returnTo={returnTo} onClose={() => setLoginTrigger(null)} />
    </main>
  );
}
