'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, FileText, LoaderCircle, NotebookPen, Plus, Search, Settings2, Trash2, X, Pencil, Check, CornerUpRight } from 'lucide-react';
import { promptHtmlToText, sanitizePromptHtml } from '@/features/prompts/content';
import { PromptRichTextEditor } from './PromptRichTextEditor';
import styles from './PromptLibrary.module.css';

type PromptSummary = { id: string; name: string; description: string };
type PromptRecord = PromptSummary & { content: string; createdAt?: number; updatedAt?: number };
type PromptForm = Pick<PromptRecord, 'name' | 'description' | 'content'>;
type PromptView = 'detail' | 'create' | 'edit';

const pageSize = 15;
const selectionStorageKey = 'vc-agent.prompt-library.last-selected';

async function readPrompt(id: string): Promise<PromptRecord> {
  const response = await fetch(`/api/prompts/${encodeURIComponent(id)}`, { cache: 'no-store' });
  const result = await response.json() as { prompt?: PromptRecord; error?: string };
  if (!response.ok || !result.prompt) throw new Error(result.error || '无法读取提示词。');
  return result.prompt;
}

function PromptPreview({ content }: { content: string }) {
  const [safeHtml, setSafeHtml] = useState('');
  useEffect(() => setSafeHtml(sanitizePromptHtml(content)), [content]);
  return safeHtml ? <div className={styles.contentPreview} dangerouslySetInnerHTML={{ __html: safeHtml }} />
    : <p className={styles.statusMessage}>暂无提示词内容</p>;
}

function PromptRow({ prompt, selected, onClick }: { prompt: PromptSummary; selected?: boolean; onClick: () => void }) {
  return <button type="button" className={styles.row} aria-selected={selected} onClick={onClick}>
    <span className={styles.rowName}>{prompt.name}</span>
    <span className={styles.rowDescription} title={prompt.description}>{prompt.description || '暂无描述'}</span>
  </button>;
}

export function PromptLibraryButton({ onUsePrompt }: { onUsePrompt: (content: string) => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [menuPosition, setMenuPosition] = useState<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number } | null>(null);
  const [prompts, setPrompts] = useState<PromptSummary[]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [listLoaded, setListLoaded] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [selectedPrompt, setSelectedPrompt] = useState<PromptRecord | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<PromptView>('detail');
  const [form, setForm] = useState<PromptForm>({ name: '', description: '', content: '' });
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [formError, setFormError] = useState('');
  const listRequestId = useRef(0);
  const managerInitialized = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const menuPanel = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  const requestList = useCallback(async (requestedPage: number, append: boolean, requestId: number, query: string) => {
    setListLoading(true);
    setListError('');
    try {
      const parameters = new URLSearchParams({ page: String(requestedPage), pageSize: String(pageSize), search: query });
      const response = await fetch(`/api/prompts?${parameters}`, { cache: 'no-store' });
      const result = await response.json() as { prompts?: PromptSummary[]; hasMore?: boolean; error?: string };
      if (!response.ok) throw new Error(result.error || '无法读取提示词。');
      if (requestId !== listRequestId.current) return;
      const nextPrompts = result.prompts ?? [];
      setPrompts((current) => {
        if (!append) return nextPrompts;
        const existingIds = new Set(current.map(({ id }) => id));
        return [...current, ...nextPrompts.filter(({ id }) => !existingIds.has(id))];
      });
      setPage(requestedPage);
      setHasMore(Boolean(result.hasMore));
      setListLoaded(true);
    } catch (error) {
      if (requestId !== listRequestId.current) return;
      setListError(error instanceof Error ? error.message : '无法读取提示词。');
      setListLoaded(true);
    } finally {
      if (requestId === listRequestId.current) setListLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!menuOpen && !managerOpen) return;
    const requestId = ++listRequestId.current;
    const timer = window.setTimeout(() => void requestList(1, false, requestId, search.trim()), 180);
    return () => {
      window.clearTimeout(timer);
      if (requestId === listRequestId.current) {
        listRequestId.current += 1;
        setListLoading(false);
      }
    };
  }, [managerOpen, menuOpen, refreshVersion, requestList, search]);

  useEffect(() => {
    if (!managerOpen || !listLoaded || managerInitialized.current) return;
    managerInitialized.current = true;
    let isCurrent = true;
    const previousId = window.localStorage.getItem(selectionStorageKey);
    const initialize = async () => {
      if (previousId) {
        try {
          const prompt = await readPrompt(previousId);
          if (!isCurrent) return;
          setSelectedPrompt(prompt);
          setSelectedId(prompt.id);
          setPrompts((current) => current.some(({ id }) => id === prompt.id)
            ? current : [{ id: prompt.id, name: prompt.name, description: prompt.description }, ...current]);
          setView('detail');
          return;
        } catch {
          window.localStorage.removeItem(selectionStorageKey);
        }
      }
      const firstPrompt = prompts[0];
      if (firstPrompt) {
        try {
          const prompt = await readPrompt(firstPrompt.id);
          if (!isCurrent) return;
          rememberSelection(prompt);
          setView('detail');
          return;
        } catch (error) {
          if (isCurrent) setFormError(error instanceof Error ? error.message : '无法读取提示词。');
        }
      }
      if (isCurrent) {
        setSelectedPrompt(null);
        setSelectedId(null);
        setView('create');
        setForm({ name: '', description: '', content: '' });
      }
    };
    void initialize();
    return () => { isCurrent = false; };
  }, [listLoaded, managerOpen, prompts]);

  useEffect(() => {
    if (!managerOpen) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setManagerOpen(false);
        return;
      }
      if (event.key !== 'Tab' || !modalRef.current) return;
      const focusable = Array.from(modalRef.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [contenteditable="true"]',
      ));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === modalRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === modalRef.current)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', closeOnEscape);
    modalRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', closeOnEscape);
      document.body.style.overflow = previousBodyOverflow;
      previousFocus?.focus({ preventScroll: true });
    };
  }, [managerOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || (!root.current?.contains(event.target) && !menuPanel.current?.contains(event.target))) setMenuOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside, true);
    return () => document.removeEventListener('pointerdown', closeOutside, true);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) {
      setMenuPosition(null);
      return;
    }
    const placeMenu = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(390, window.innerWidth - 24);
      const left = Math.max(12, Math.min(rect.right - width, window.innerWidth - width - 12));
      const above = Math.max(0, rect.top - 16);
      const below = Math.max(0, window.innerHeight - rect.bottom - 16);
      const openAbove = above >= 180 || above >= below;
      const room = openAbove ? above : below;
      const maxHeight = Math.max(80, Math.min(520, window.innerHeight * 0.72, room));
      setMenuPosition({
        left,
        width,
        maxHeight,
        ...(openAbove ? { bottom: window.innerHeight - rect.top + 9 } : { top: rect.bottom + 9 }),
      });
    };
    placeMenu();
    window.addEventListener('resize', placeMenu);
    window.addEventListener('scroll', placeMenu, true);
    const observer = new ResizeObserver(placeMenu);
    if (trigger.current) observer.observe(trigger.current);
    return () => {
      window.removeEventListener('resize', placeMenu);
      window.removeEventListener('scroll', placeMenu, true);
      observer.disconnect();
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMenuOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [menuOpen]);

  function rememberSelection(prompt: PromptRecord) {
    setSelectedPrompt(prompt);
    setSelectedId(prompt.id);
    window.localStorage.setItem(selectionStorageKey, prompt.id);
  }

  const loadMore = () => {
    if (!listLoading && hasMore) {
      const requestId = ++listRequestId.current;
      void requestList(page + 1, true, requestId, search.trim());
    }
  };

  const selectPrompt = async (id: string) => {
    setFormError('');
    try {
      const prompt = await readPrompt(id);
      rememberSelection(prompt);
      setView('detail');
      setDeleteConfirm(false);
      if (menuOpen) {
        onUsePrompt(prompt.content);
        setMenuOpen(false);
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '无法读取提示词。');
    }
  };

  const openManager = () => {
    setMenuOpen(false);
    setSearch('');
    setListLoaded(false);
    managerInitialized.current = false;
    setManagerOpen(true);
  };

  const closeManager = () => {
    setManagerOpen(false);
    managerInitialized.current = false;
    setDeleteConfirm(false);
    setFormError('');
  };

  const startNewPrompt = () => {
    setSelectedPrompt(null);
    setSelectedId(null);
    setView('create');
    setForm({ name: '', description: '', content: '' });
    setFormError('');
    setDeleteConfirm(false);
  };

  const startEditing = () => {
    if (!selectedPrompt) return;
    setForm({ name: selectedPrompt.name, description: selectedPrompt.description, content: selectedPrompt.content });
    setFormError('');
    setView('edit');
  };

  const savePrompt = async () => {
    if (!form.name.trim() || saving) return;
    setSaving(true);
    setFormError('');
    try {
      const isEditing = view === 'edit' && selectedId;
      const response = await fetch(isEditing ? `/api/prompts/${encodeURIComponent(selectedId)}` : '/api/prompts', {
        method: isEditing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, content: sanitizePromptHtml(form.content) }),
      });
      const result = await response.json() as { prompt?: PromptRecord; error?: string };
      if (!response.ok || !result.prompt) throw new Error(result.error || '保存失败，请重试。');
      rememberSelection(result.prompt);
      setView('detail');
      setDeleteConfirm(false);
      setRefreshVersion((current) => current + 1);
      window.dispatchEvent(new Event('prompt-library-change'));
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '保存失败，请重试。');
    } finally {
      setSaving(false);
    }
  };

  const deletePrompt = async () => {
    if (!selectedId || deleting) return;
    setDeleting(true);
    setFormError('');
    try {
      const response = await fetch(`/api/prompts/${encodeURIComponent(selectedId)}`, { method: 'DELETE' });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error || '删除失败，请重试。');
      if (window.localStorage.getItem(selectionStorageKey) === selectedId) window.localStorage.removeItem(selectionStorageKey);
      setSelectedPrompt(null);
      setSelectedId(null);
      setDeleteConfirm(false);
      setView('create');
      setForm({ name: '', description: '', content: '' });
      setRefreshVersion((current) => current + 1);
      window.dispatchEvent(new Event('prompt-library-change'));
    } catch (error) {
      setFormError(error instanceof Error ? error.message : '删除失败，请重试。');
    } finally {
      setDeleting(false);
    }
  };

  const useSelectedPrompt = () => {
    if (!selectedPrompt) return;
    onUsePrompt(selectedPrompt.content);
    closeManager();
  };

  const shownRows = prompts;
  const emptyLabel = listError ? '无法加载提示词' : search.trim() ? '没有匹配的提示词' : '还没有提示词';
  const Dialog = managerOpen ? createPortal(
    <div className={styles.overlay} onPointerDown={(event) => { if (event.target === event.currentTarget) closeManager(); }}>
      <section ref={modalRef} className={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="prompt-library-title" tabIndex={-1}>
        <aside className={styles.side}>
          <label className={styles.searchWrap}>
            <Search size={16} aria-hidden="true" />
            <input className={styles.searchInput} value={search} maxLength={80} onChange={(event) => setSearch(event.target.value)}
              placeholder="搜索提示词" aria-label="搜索提示词" />
          </label>
          <button type="button" className={styles.newButton} aria-current={view === 'create' ? 'true' : undefined} onClick={startNewPrompt}>
            <Plus size={19} aria-hidden="true" /><span>新增提示词</span>
          </button>
          <div className={styles.sideLabel}>我的提示词</div>
          <div className={`${styles.libraryRows} canvas-hover-scrollbar`}>
            {shownRows.map((prompt) => <button type="button" key={prompt.id} className={styles.libraryRow}
              aria-current={prompt.id === selectedId && view !== 'create' ? 'true' : undefined} onClick={() => void selectPrompt(prompt.id)}>
              <FileText size={16} className="shrink-0 text-[#999]" aria-hidden="true" /><span>{prompt.name}</span>
            </button>)}
            {listLoading && !shownRows.length ? <div className={styles.loading}><LoaderCircle className="animate-spin" size={18} />正在加载提示词</div> : null}
            {!listLoading && !shownRows.length ? <div className={styles.empty}><NotebookPen size={25} aria-hidden="true" /><span>{emptyLabel}</span></div> : null}
            {listError ? <p className={styles.statusMessage} role="alert">{listError}</p> : null}
            {hasMore ? <div className={styles.moreRow}><button type="button" className={styles.moreButton} onClick={loadMore} disabled={listLoading}>
              {listLoading ? <LoaderCircle size={13} className="animate-spin" /> : <ChevronDown size={14} />}展示更多
            </button></div> : null}
          </div>
        </aside>
        <div className={styles.editorPane}>
          <header className={styles.paneHeader}>
            <h2 id="prompt-library-title" className={styles.paneTitle}>{view === 'create' ? '新增提示词' : view === 'edit' ? '编辑提示词' : selectedPrompt?.name ?? '提示词'}</h2>
            <div className={styles.headerActions}>
              {view === 'detail' && selectedPrompt ? <>
                <button type="button" className={styles.primaryButton} onClick={useSelectedPrompt}><CornerUpRight size={14} aria-hidden="true" />去使用</button>
                <button type="button" className={styles.iconButton} aria-label="编辑提示词" title="编辑" onClick={startEditing}><Pencil size={15} /></button>
                {deleteConfirm ? <span className={styles.deleteConfirm}>
                  <button type="button" className={styles.dangerButton} onClick={() => void deletePrompt()} disabled={deleting}>{deleting ? '正在删除' : '确认删除'}</button>
                  <button type="button" className={styles.secondaryButton} onClick={() => setDeleteConfirm(false)}>取消</button>
                </span> : <button type="button" className={`${styles.iconButton} ${styles.iconButtonDanger}`} aria-label="删除提示词" title="删除" onClick={() => setDeleteConfirm(true)}><Trash2 size={15} /></button>}
              </> : null}
              <button type="button" className={styles.iconButton} aria-label="关闭提示词管理" title="关闭" onClick={closeManager}><X size={17} /></button>
            </div>
          </header>

          {view === 'detail' && selectedPrompt ? <div className={styles.viewContent}>
            <div className={`${styles.fields} ${styles.detailFields}`}>
              <div className={styles.field}><span>名称</span><p className="text-[15px] font-normal text-[#e8e8e8]">{selectedPrompt.name}</p></div>
              <div className={styles.field}><span>描述</span><p className="whitespace-pre-wrap text-[14px] font-normal leading-relaxed text-[#d5d5d5]">{selectedPrompt.description || '暂无描述'}</p></div>
              <div className={styles.field}><span>内容</span><PromptPreview content={selectedPrompt.content} /></div>
              {formError ? <p role="alert" className={styles.statusMessage}>{formError}</p> : null}
            </div>
          </div> : null}

          {view === 'edit' || view === 'create' ? <>
            <div className={`${styles.fields} ${styles.formFields}`}>
            <label className={styles.field}>
              <span className={styles.fieldTitle}><span>名称 <b className="text-red-300">*</b></span><span className={styles.count}>{form.name.length}/30</span></span>
              <input className={styles.input} value={form.name} maxLength={30} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                placeholder="输入提示词名称" />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldTitle}><span>描述</span><span className={styles.count}>{form.description.length}/80</span></span>
              <textarea className={styles.textarea} value={form.description} maxLength={80} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
                placeholder="简要描述提示词的用途" />
            </label>
            <div className={`${styles.field} ${styles.contentField}`}>
              <span className={styles.fieldTitle}><span>内容</span><span className={styles.count}>支持富文本格式</span></span>
              <PromptRichTextEditor value={form.content} onChange={(content) => setForm((current) => ({ ...current, content }))} placeholder="输入提示词内容，支持格式化、列表和引用" />
            </div>
            {formError ? <p role="alert" className={styles.statusMessage}>{formError}</p> : null}
            </div>
            <footer className={styles.formFooter}>
              <button type="button" className={styles.primaryButton} disabled={!form.name.trim() || saving} onClick={() => void savePrompt()}>
                {saving ? <LoaderCircle size={15} className="animate-spin" /> : <Check size={15} />}保存
              </button>
            </footer>
          </> : null}
          {view === 'detail' && !selectedPrompt ? <div className={styles.empty}><NotebookPen size={27} /><span>选择一个提示词，或新建提示词</span></div> : null}
        </div>
      </section>
    </div>, document.body,
  ) : null;

  return <div ref={root} className={styles.promptRoot} data-prompt-library-root>
    <button ref={trigger} type="button" className={styles.trigger} aria-label="打开提示词" title="提示词" aria-expanded={menuOpen}
      onMouseDown={(event) => event.preventDefault()} onClick={() => setMenuOpen((open) => !open)}>
      <NotebookPen size={19} aria-hidden="true" />
    </button>
    {menuOpen ? createPortal(
      <div ref={menuPanel} className={styles.menu} role="dialog" aria-label="提示词列表"
        style={menuPosition ?? { visibility: 'hidden', left: 12, bottom: 12, width: 390, maxHeight: 420 }}
        onMouseDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
        <label className={styles.searchWrap}>
          <Search size={15} aria-hidden="true" />
          <input className={styles.searchInput} value={search} maxLength={80} onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索提示词" aria-label="搜索提示词" />
        </label>
        <div className={`${styles.menuRows} canvas-hover-scrollbar`}>
          {shownRows.map((prompt) => <PromptRow key={prompt.id} prompt={prompt} onClick={() => void selectPrompt(prompt.id)} />)}
          {listLoading && !shownRows.length ? <div className={styles.loading}><LoaderCircle className="animate-spin" size={17} />正在加载</div> : null}
          {!listLoading && !shownRows.length ? <div className={styles.empty}>
            <NotebookPen size={24} aria-hidden="true" /><span>{emptyLabel}</span>
          </div> : null}
          {listError ? <p className={styles.statusMessage} role="alert">{listError}</p> : null}
        </div>
        <footer className={styles.menuFooter}>
          <button type="button" className={styles.manageButton} onMouseDown={(event) => event.preventDefault()} onClick={openManager}>
            <Settings2 size={16} aria-hidden="true" />管理提示词
          </button>
          {hasMore ? <button type="button" className={styles.moreButton} onClick={loadMore} disabled={listLoading}>
            {listLoading ? <LoaderCircle size={13} className="animate-spin" /> : <ChevronDown size={14} />}展示更多
          </button> : null}
        </footer>
      </div>, document.body,
    ) : null}
    {Dialog}
  </div>;
}
