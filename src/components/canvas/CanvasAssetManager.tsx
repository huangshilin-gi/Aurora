'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type DragEvent as ReactDragEvent, type RefObject, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Check, ChevronDown, ChevronRight, Copy, Download, FileText, Filter, Folder, FolderSearch, Grid2X2, LoaderCircle, MessageSquarePlus, MoreHorizontal, Pencil, Search, Trash2, Type, X } from 'lucide-react';
import { CanvasPreview } from '@/components/workspace/CanvasPreview';
import { WorkflowNodeIcon } from '@/components/canvas/WorkflowNodeIcon';
import { CanvasMediaSession, listCanvases, loadCanvas } from '@/features/workspaces/canvas-repository';
import type { CanvasSummary } from '@/features/workspaces/types';
import { getWorkflowGroups } from '@/lib/workflow-groups';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';
import { getPromptNodeText } from '@/lib/workflow-prompts';
import { clearCanvasAssetDrag, registerCanvasAssetDrag } from '@/lib/canvas-asset-drag';
import { canvasAssetDragType, isCanvasAssetDraggable } from '@/lib/workflow-operations';
import { getCanvasAssetMedia, getConnectedWorkflowNodeIds, syncWorkflowReferenceAssets } from '@/lib/workflow-reference-assets';
import type { WorkflowEdge, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import styles from '@/components/canvas/CanvasAssetManager.module.css';

type AssetCategory = 'image' | 'video' | 'audio' | 'text' | 'director' | 'other' | 'group';
type NodeAssetCategory = Exclude<AssetCategory, 'group'>;
type AssetTab = 'canvas' | 'all';
type DateFilter = 'all' | 'week' | 'month' | 'quarter';
type AssetAction = { nodeId: string; trigger: HTMLButtonElement; view: 'menu' | 'rename' };
type AssetCardActions = {
  openNodeId?: string;
  open: (node: WorkflowNode, trigger: HTMLButtonElement) => void;
};

type Props = {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  currentCanvasId: string;
  open: boolean;
  onLocate: (node: WorkflowNode) => void;
  onCreate: (node: WorkflowNode) => void;
  canAddToConversation: (node: WorkflowNode) => boolean;
  onAddToConversation: (node: WorkflowNode) => void;
  onRename: (id: string, name: string, field?: 'title' | 'referenceName') => void;
  onDelete: (node: WorkflowNode) => void;
  onClose: () => void;
  triggerRef: RefObject<HTMLButtonElement | null>;
};

const categoryOptions: Array<{ id: AssetCategory; label: string }> = [
  { id: 'image', label: '图片' },
  { id: 'video', label: '视频' },
  { id: 'text', label: '文本' },
  { id: 'group', label: '组' },
];

function nodeCategory(node: WorkflowNode): NodeAssetCategory {
  if (node.data.kind === 'prompt' || isMarkdownMedia(node.data.media)) return 'text';
  if (node.data.kind === 'agent') return 'director';
  if (node.data.media?.kind === 'image' || node.data.generatedImages?.length || node.data.storyboardFrames?.length
    || ['image', 'panorama', 'draw', 'storyboard'].includes(node.data.kind)) return 'image';
  if (node.data.media?.kind === 'video' || node.data.kind === 'video') return 'video';
  if (node.data.media?.kind === 'audio') return 'audio';
  return 'other';
}

function isMarkdownMedia(media?: WorkflowMediaAsset): boolean {
  return media?.kind === 'file' && (media.mimeType === 'text/markdown' || /\.md$/iu.test(media.name));
}

function assetNameField(node: WorkflowNode): 'title' | 'referenceName' {
  return node.data.kind === 'material' || node.data.kind === 'draw' ? 'referenceName' : 'title';
}

function nodeLabel(node: WorkflowNode): string {
  return node.data[assetNameField(node)]?.trim() || node.data.title || node.data.media?.name || '未命名节点';
}

function durationLabel(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '';
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':'
    + String(Math.floor(seconds % 60)).padStart(2, '0');
}

function AssetThumbnail({ node, media }: { node: WorkflowNode; media?: WorkflowMediaAsset }) {
  const [loadedDuration, setLoadedDuration] = useState<number>();
  if (node.data.kind === 'prompt') {
    return <span className="grid size-full place-items-center text-[#62666a]"><Type size={39} aria-hidden="true" /></span>;
  }
  if (media?.kind === 'image') {
    return <img src={getImagePreviewUrl(media)} alt="" loading="lazy" draggable={false} className="size-full object-cover" />;
  }
  if (media?.kind === 'video') {
    return (
      <>
        <video src={media.storageUrl || media.url} muted playsInline preload="metadata" tabIndex={-1} aria-hidden="true" draggable={false}
          className="pointer-events-none size-full object-cover" onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            if (Number.isFinite(video.duration) && video.duration > 0) setLoadedDuration(video.duration);
            if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA && video.duration > 0) video.currentTime = Math.min(0.01, video.duration / 100);
          }} />
        <span className="absolute bottom-1.5 left-1.5 rounded-[5px] bg-black/75 px-1.5 py-0.5 text-[10px] leading-4 text-white">
          {durationLabel(loadedDuration || media.durationSeconds)}
        </span>
      </>
    );
  }
  if (isMarkdownMedia(media)) {
    return (
      <span className="relative grid size-full place-items-center text-[#d8e3ff]">
        <FileText size={58} strokeWidth={1.5} aria-hidden="true" />
        <span className="absolute top-[54%] text-[16px] font-semibold italic text-[#4f7cff]">MD</span>
      </span>
    );
  }
  return (
    <span className="grid size-full place-items-center text-[#62666a]">
      <WorkflowNodeIcon kind={node.data.kind} size={37} />
    </span>
  );
}

export function CanvasAssetManager({ nodes, edges, currentCanvasId, open, onLocate, onCreate,
  canAddToConversation, onAddToConversation, onRename, onDelete, onClose, triggerRef }: Props) {
  const [present, setPresent] = useState(open);
  const panelRef = useRef<HTMLElement>(null);
  const lastOpenWidth = useRef<number | undefined>(undefined);
  const filterRootRef = useRef<HTMLDivElement>(null);
  const filterTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<AssetTab>('canvas');
  const [allCanvases, setAllCanvases] = useState<CanvasSummary[]>([]);
  const [canvasListStatus, setCanvasListStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [canvasListAttempt, setCanvasListAttempt] = useState(0);
  const [selectedCanvas, setSelectedCanvas] = useState<CanvasSummary | null>(null);
  const [selectedCanvasNodes, setSelectedCanvasNodes] = useState<WorkflowNode[]>([]);
  const [selectedCanvasEdges, setSelectedCanvasEdges] = useState<WorkflowEdge[]>([]);
  const [selectedCanvasStatus, setSelectedCanvasStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [selectedCanvasAttempt, setSelectedCanvasAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [searchExpanded, setSearchExpanded] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [dateFilterOpen, setDateFilterOpen] = useState(false);
  const [dateFilter, setDateFilter] = useState<DateFilter>('all');
  const [selectedCategories, setSelectedCategories] = useState<AssetCategory[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [assetAction, setAssetAction] = useState<AssetAction | null>(null);
  const [referenceNodeId, setReferenceNodeId] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (open && panelRef.current) lastOpenWidth.current = panelRef.current.getBoundingClientRect().width;
  }, [open, present]);

  useEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    if (!present) return;
    const timeout = window.setTimeout(() => setPresent(false), 220);
    return () => window.clearTimeout(timeout);
  }, [open, present]);

  const isProjectView = activeTab === 'all' && selectedCanvas !== null;
  const sourceNodes = isProjectView ? selectedCanvasNodes : nodes;
  const assetEdges = isProjectView ? selectedCanvasEdges : edges;
  const assetNodes = useMemo(() => syncWorkflowReferenceAssets(sourceNodes, assetEdges), [sourceNodes, assetEdges]);
  const referenceNode = referenceNodeId ? nodes.find((node) => node.id === referenceNodeId) : undefined;
  const referenceNodeIds = useMemo(() => activeTab === 'canvas' && referenceNode
    ? getConnectedWorkflowNodeIds(nodes, edges, referenceNode.id) : null, [activeTab, edges, nodes, referenceNode]);
  const actionNode = open && activeTab === 'canvas' && assetAction ? nodes.find((node) => node.id === assetAction.nodeId) : undefined;
  const groups = useMemo(() => getWorkflowGroups(assetNodes), [assetNodes]);
  const categoryCounts = useMemo(() => {
    const counts = new Map<AssetCategory, number>(categoryOptions.map(({ id }) => [id, 0]));
    for (const node of assetNodes) {
      if (referenceNodeIds && !referenceNodeIds.has(node.id)) continue;
      const category = nodeCategory(node);
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
    counts.set('group', referenceNodeIds ? new Set(assetNodes.flatMap((node) =>
      node.data.group && referenceNodeIds.has(node.id) ? [node.data.group.id] : [])).size : groups.length);
    return counts;
  }, [assetNodes, groups, referenceNodeIds]);
  const visibleNodes = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    return assetNodes.filter((node) => {
      if (referenceNodeIds && !referenceNodeIds.has(node.id)) return false;
      const matchesQuery = !normalizedQuery || [
        nodeLabel(node),
        node.data.title,
        node.data.referenceName,
        node.data.media?.name,
      ].some((value) => value?.toLocaleLowerCase().includes(normalizedQuery));
      const matchesCategory = selectedCategories.length === 0
        || selectedCategories.includes(nodeCategory(node))
        || (selectedCategories.includes('group') && Boolean(node.data.group));
      return matchesQuery && matchesCategory;
    });
  }, [assetNodes, query, referenceNodeIds, selectedCategories]);

  const ungroupedNodes = visibleNodes.filter((node) => !node.data.group);
  const groupedNodes = groups.flatMap((group) => {
    const members = visibleNodes.filter((node) => node.data.group?.id === group.id);
    return members.length ? [{ group, nodes: members }] : [];
  });
  const hasResults = ungroupedNodes.length > 0 || groupedNodes.length > 0;
  const visibleCanvases = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const now = Date.now();
    const maxAge = dateFilter === 'week' ? 7 * 24 * 60 * 60 * 1000
      : dateFilter === 'month' ? 30 * 24 * 60 * 60 * 1000
        : dateFilter === 'quarter' ? 90 * 24 * 60 * 60 * 1000 : undefined;
    return allCanvases.filter((canvas) => {
      if (canvas.id === currentCanvasId) return false;
      const matchesQuery = !normalizedQuery || (canvas.title || '未命名项目').toLocaleLowerCase().includes(normalizedQuery);
      const updatedAt = canvas.updatedAt || canvas.createdAt;
      const matchesDate = maxAge === undefined || (updatedAt > 0 && now - updatedAt <= maxAge);
      return matchesQuery && matchesDate;
    });
  }, [allCanvases, currentCanvasId, dateFilter, query]);

  const resetSearch = useCallback(() => {
    setQuery('');
    setSearchExpanded(false);
  }, []);
  const closeAssetAction = useCallback((restoreFocus = false) => {
    if (restoreFocus) assetAction?.trigger.focus({ preventScroll: true });
    setAssetAction(null);
  }, [assetAction]);

  useEffect(() => {
    if (!actionNode) setAssetAction(null);
  }, [actionNode]);

  const returnToFolders = useCallback(() => {
    setSelectedCanvas(null);
    setSelectedCanvasNodes([]);
    setSelectedCanvasEdges([]);
    setSelectedCanvasStatus('idle');
    setSelectedCanvasAttempt(0);
    setSelectedCategories([]);
    setCollapsedGroups({});
    resetSearch();
    setFilterOpen(false);
    setDateFilterOpen(false);
  }, [resetSearch]);

  useEffect(() => {
    if (!open || activeTab !== 'all' || selectedCanvas || canvasListStatus === 'ready' || canvasListStatus === 'error') return;
    const controller = new AbortController();
    setCanvasListStatus('loading');
    void listCanvases(true, controller.signal).then((canvases) => {
      if (controller.signal.aborted) return;
      setAllCanvases(canvases);
      setCanvasListStatus('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setCanvasListStatus('error');
    });
    return () => controller.abort();
  }, [activeTab, canvasListAttempt, open, selectedCanvas?.id]);

  useEffect(() => {
    if (!open || activeTab !== 'all' || !selectedCanvas || selectedCanvasStatus === 'ready') return;
    let active = true;
    const mediaSession = new CanvasMediaSession();
    setSelectedCanvasStatus('loading');
    void loadCanvas(selectedCanvas.id, mediaSession).then((canvas) => {
      if (!active) return;
      if (!canvas) {
        setSelectedCanvasStatus('error');
        return;
      }
      setSelectedCanvasNodes(canvas.nodes);
      setSelectedCanvasEdges(canvas.edges);
      setSelectedCanvasStatus('ready');
    }).catch(() => {
      if (active) setSelectedCanvasStatus('error');
    });
    return () => {
      active = false;
      mediaSession.dispose();
    };
  }, [activeTab, open, selectedCanvas?.id, selectedCanvasAttempt]);

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (actionNode) {
        closeAssetAction(true);
        return;
      }
      if (filterOpen || dateFilterOpen) {
        setFilterOpen(false);
        setDateFilterOpen(false);
        filterTriggerRef.current?.focus({ preventScroll: true });
        return;
      }
      if (searchExpanded) {
        resetSearch();
        return;
      }
      if (isProjectView) {
        returnToFolders();
        return;
      }
      if (referenceNode) {
        setReferenceNodeId(null);
        return;
      }
      onClose();
      requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    };
    document.addEventListener('keydown', closeOnEscape, true);
    return () => document.removeEventListener('keydown', closeOnEscape, true);
  }, [actionNode, closeAssetAction, dateFilterOpen, filterOpen, isProjectView, onClose, open, referenceNode, resetSearch, returnToFolders, searchExpanded, triggerRef]);

  useEffect(() => {
    if (!filterOpen && !dateFilterOpen) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof Node && !filterRootRef.current?.contains(event.target)) {
        setFilterOpen(false);
        setDateFilterOpen(false);
      }
    };
    document.addEventListener('pointerdown', closeOnOutsidePress, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress, true);
  }, [dateFilterOpen, filterOpen]);

  const toggleCategory = (category: AssetCategory) => {
    setSelectedCategories((current) => current.includes(category)
      ? current.filter((item) => item !== category)
      : [...current, category]);
  };

  if (!present) return null;

  const openSearch = () => {
    setSearchExpanded(true);
    requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
  };

  const setTab = (tab: AssetTab) => {
    setActiveTab(tab);
    setSelectedCanvas(null);
    setSelectedCanvasNodes([]);
    setSelectedCanvasEdges([]);
    setSelectedCanvasStatus('idle');
    setSelectedCanvasAttempt(0);
    if (tab === 'all') setCanvasListStatus('idle');
    setCanvasListAttempt(0);
    setDateFilter('all');
    setSelectedCategories([]);
    setCollapsedGroups({});
    resetSearch();
    setFilterOpen(false);
    setDateFilterOpen(false);
    setReferenceNodeId(null);
    closeAssetAction();
  };

  const openCanvasFolder = (canvas: CanvasSummary) => {
    setSelectedCanvas(canvas);
    setSelectedCanvasNodes([]);
    setSelectedCanvasEdges([]);
    setSelectedCanvasStatus('idle');
    setSelectedCanvasAttempt(0);
    setSelectedCategories([]);
    setCollapsedGroups({});
    resetSearch();
    setFilterOpen(false);
    setDateFilterOpen(false);
  };

  return (
    <aside ref={panelRef} id="canvas-asset-manager-panel" data-canvas-overlay="left" data-canvas-asset-manager
      className={`${styles.panel} ${open ? styles.panelEnter : styles.panelExit} absolute inset-y-0 left-0 z-20 flex w-[var(--canvas-assets-width)] flex-col bg-[#0b0b0b] pt-[78px] shadow-[12px_0_32px_rgba(0,0,0,.24)] max-[760px]:pt-[48px]`}
      style={!open && lastOpenWidth.current ? { width: lastOpenWidth.current } : undefined}
      aria-label="资产管理" aria-hidden={!open || undefined} inert={!open}>
      {!isProjectView ? (
        <div className="flex shrink-0 items-center gap-2 px-2">
          <button type="button" aria-current={activeTab === 'canvas' ? 'page' : undefined} onClick={() => setTab('canvas')}
            className={'flex h-9 items-center rounded-[12px] px-4 text-[14px] font-normal transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white '
              + (activeTab === 'canvas' ? 'bg-[#202020] text-white' : 'text-[#858585] hover:text-white')}>
            画布资产
          </button>
          <button type="button" aria-current={activeTab === 'all' ? 'page' : undefined} onClick={() => setTab('all')}
            className={'h-9 rounded-[12px] px-2 text-[14px] font-normal transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white '
              + (activeTab === 'all' ? 'bg-[#202020] text-white' : 'text-[#858585] hover:text-white')}>
            全部资产
          </button>
        </div>
      ) : null}

      {isProjectView ? (
        <div className="mt-2 flex min-h-11 shrink-0 items-center gap-2 px-2">
          {!searchExpanded ? (
            <>
              <button type="button" onClick={returnToFolders}
                className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-[10px] px-2 text-[14px] text-white transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white">
                <ArrowLeft size={17} aria-hidden="true" />
                <span>返回</span>
              </button>
              <button type="button" aria-label="搜索节点" title="搜索节点" onClick={openSearch}
                className="ml-auto grid size-10 shrink-0 place-items-center rounded-[10px] text-[#dedede] transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white">
                <Search size={19} aria-hidden="true" />
              </button>
            </>
          ) : (
            <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[12px] border border-white/[.12] px-3 text-[#aaa] focus-within:border-white/[.28]">
              <Search size={18} className="shrink-0" aria-hidden="true" />
              <input ref={searchInputRef} value={query} onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder="搜索节点…" aria-label="搜索节点" className="min-w-0 flex-1 bg-transparent text-[12px] text-white outline-none placeholder:text-[#676767]" />
              <button type="button" aria-label="收起搜索" onClick={resetSearch}
                className="grid size-7 shrink-0 place-items-center rounded-md text-[#a8a8a8] hover:text-white focus-visible:outline-2 focus-visible:outline-white">
                <X size={17} aria-hidden="true" />
              </button>
            </label>
          )}
          <TypeFilterMenu open={filterOpen} setOpen={setFilterOpen} selectedCategories={selectedCategories}
            toggleCategory={toggleCategory} clearCategories={() => setSelectedCategories([])} categoryCounts={categoryCounts}
            rootRef={filterRootRef} triggerRef={filterTriggerRef} />
          <Grid2X2 size={19} className="mx-1 shrink-0 text-white" aria-hidden="true" />
        </div>
      ) : activeTab === 'all' ? (
        <div className="mt-4 flex min-h-11 shrink-0 items-center gap-2 px-2">
          <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-[12px] border border-white/[.12] px-3 text-[#aaa] focus-within:border-white/[.28]">
            <Search size={18} className="shrink-0" aria-hidden="true" />
            <input value={query} onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder="搜索画布…" aria-label="搜索画布" className="min-w-0 flex-1 bg-transparent text-[12px] text-white outline-none placeholder:text-[#676767]" />
          </label>
          <DateFilterMenu dateFilter={dateFilter} setDateFilter={setDateFilter} open={dateFilterOpen}
            setOpen={setDateFilterOpen} rootRef={filterRootRef} triggerRef={filterTriggerRef} />
          <Grid2X2 size={19} className="mx-1 shrink-0 text-white" aria-hidden="true" />
        </div>
      ) : (
        <div className="mt-4 flex shrink-0 items-center gap-3 px-2">
          <label className="flex h-[44px] min-w-0 flex-1 items-center gap-3 rounded-[13px] border border-white/[.12] px-4 text-[#a9a9a9] focus-within:border-white/[.28]">
            <Search size={19} className="shrink-0" aria-hidden="true" />
            <input ref={searchInputRef} value={query} onChange={(event) => setQuery(event.currentTarget.value)} placeholder="搜索节点…"
              aria-label="搜索节点" className="min-w-0 flex-1 bg-transparent text-[12px] text-white outline-none placeholder:text-[#676767]" />
            {query ? <button type="button" aria-label="清除搜索" onClick={() => { setQuery(''); searchInputRef.current?.focus(); }}
              className="grid size-6 shrink-0 place-items-center rounded text-secondary hover:text-white focus-visible:outline-2 focus-visible:outline-white"><X size={15} aria-hidden="true" /></button> : null}
          </label>
          <TypeFilterMenu open={filterOpen} setOpen={setFilterOpen} selectedCategories={selectedCategories}
            toggleCategory={toggleCategory} clearCategories={() => setSelectedCategories([])} categoryCounts={categoryCounts}
            rootRef={filterRootRef} triggerRef={filterTriggerRef} />
          <Grid2X2 size={19} className="mx-1 shrink-0 text-white" aria-hidden="true" />
        </div>
      )}

      {activeTab === 'canvas' && referenceNode ? (
        <div className="mx-2 mt-3 flex shrink-0 items-center gap-2 rounded-lg bg-white/[.08] py-1 pl-2.5 pr-1 text-xs text-ink">
          <FolderSearch size={15} className="shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate" title={nodeLabel(referenceNode)}>查看引用 · {nodeLabel(referenceNode)}</span>
          <button type="button" aria-label="清除引用筛选" onClick={() => { setReferenceNodeId(null); searchInputRef.current?.focus(); }}
            className="grid size-7 shrink-0 place-items-center rounded-md text-secondary hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white"><X size={15} aria-hidden="true" /></button>
        </div>
      ) : null}
      <div className="canvas-hover-scrollbar min-h-0 flex-1 overflow-y-scroll overscroll-contain px-2 pb-8 pt-5" onScroll={() => closeAssetAction()}>
        {activeTab === 'all' && !selectedCanvas ? (
          <FolderBrowser
            canvases={visibleCanvases}
            status={canvasListStatus}
            dateFilter={dateFilter}
            onOpen={openCanvasFolder}
            onRetry={() => { setCanvasListStatus('idle'); setCanvasListAttempt((attempt) => attempt + 1); }}
          />
        ) : isProjectView ? (
          selectedCanvasStatus === 'loading' ? (
            <p role="status" className="py-12 text-center text-[13px] text-[#8b8b8b]">正在加载画布资产…</p>
          ) : selectedCanvasStatus === 'error' ? (
            <div className="flex flex-col items-center gap-3 py-12 text-center text-[13px] text-[#a0a0a0]">
              <p>无法加载该画布的资产。</p>
              <button type="button" onClick={() => { setSelectedCanvasStatus('idle'); setSelectedCanvasAttempt((attempt) => attempt + 1); }}
                className="rounded-[9px] bg-white/[.08] px-3 py-2 text-white hover:bg-white/[.13] focus-visible:outline-2 focus-visible:outline-white">
                重试
              </button>
            </div>
          ) : (
            <NodeAssetList ungroupedNodes={ungroupedNodes} groupedNodes={groupedNodes}
              hasResults={hasResults} collapsedGroups={collapsedGroups} setCollapsedGroups={setCollapsedGroups} onCreate={onCreate} />
          )
        ) : (
          <NodeAssetList ungroupedNodes={ungroupedNodes} groupedNodes={groupedNodes}
            hasResults={hasResults} collapsedGroups={collapsedGroups} setCollapsedGroups={setCollapsedGroups} onLocate={onLocate} onCreate={onCreate}
            actions={{
              openNodeId: actionNode?.id,
              open: (node, trigger) => {
                setFilterOpen(false);
                setAssetAction((current) => current?.nodeId === node.id ? null : { nodeId: node.id, trigger, view: 'menu' });
              },
            }} />
        )}
      </div>
      {assetAction && actionNode ? <AssetActionPopup key={actionNode.id} action={assetAction} node={actionNode}
        canAddToConversation={canAddToConversation(actionNode)} onClose={closeAssetAction}
        onDuplicate={() => { closeAssetAction(true); onCreate(actionNode); }}
        onAddToConversation={() => { closeAssetAction(); onAddToConversation(actionNode); }}
        onViewReferences={() => {
          closeAssetAction(true);
          setQuery('');
          setSelectedCategories([]);
          setCollapsedGroups({});
          setReferenceNodeId(actionNode.id);
        }}
        onStartRename={() => setAssetAction({ ...assetAction, view: 'rename' })}
        onRename={(name) => {
          onRename(actionNode.id, name, assetNameField(actionNode));
          closeAssetAction(true);
        }}
        onDelete={() => {
          closeAssetAction();
          if (referenceNodeId === actionNode.id) setReferenceNodeId(null);
          onDelete(actionNode);
          searchInputRef.current?.focus({ preventScroll: true });
        }} /> : null}
    </aside>
  );
}

function TypeFilterMenu({ open, setOpen, selectedCategories, toggleCategory, clearCategories, categoryCounts, rootRef, triggerRef }: {
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  selectedCategories: AssetCategory[];
  toggleCategory: (category: AssetCategory) => void;
  clearCategories: () => void;
  categoryCounts: Map<AssetCategory, number>;
  rootRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <div ref={rootRef} className="relative shrink-0">
      <button ref={triggerRef} type="button" aria-label="筛选节点类型" title="筛选节点类型"
        aria-expanded={open} aria-haspopup="true" aria-controls={open ? 'canvas-asset-type-filter' : undefined}
        onClick={() => setOpen((value) => !value)}
        className={'grid size-[44px] place-items-center rounded-[12px] text-[#dedede] transition-colors hover:bg-[#202020] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white '
          + (open || selectedCategories.length ? 'bg-[#202020]' : '')}>
        <Filter size={20} aria-hidden="true" />
      </button>
      {open ? (
        <div id="canvas-asset-type-filter" role="group" aria-label="节点类型" className="canvas-hover-scrollbar absolute right-0 top-[calc(100%+10px)] z-30 max-h-[min(70dvh,480px)] w-[220px] overflow-y-auto rounded-[18px] bg-[#252525] p-2 shadow-[0_16px_40px_rgba(0,0,0,.5)]">
          <div className="flex items-center justify-between px-3 pb-1 pt-2">
            <span className="text-[13px] text-[#858585]">节点类型</span>
            <button type="button" disabled={!selectedCategories.length} onClick={clearCategories}
              className="rounded px-1 text-[12px] text-[#b8b8b8] transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40">
              清除
            </button>
          </div>
          {categoryOptions.map(({ id, label }) => {
            const selected = selectedCategories.includes(id);
            return (
              <button key={id} type="button" role="checkbox" aria-checked={selected} onClick={() => toggleCategory(id)}
                className="flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 text-left text-[14px] text-[#e6e6e6] transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white">
                <span className={'grid size-[18px] shrink-0 place-items-center rounded-[5px] '
                  + (selected ? 'bg-white text-[#171717]' : 'bg-white/[.08] text-transparent')}>
                  {selected ? <Check size={13} strokeWidth={2.6} aria-hidden="true" /> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className="text-[13px] tabular-nums text-[#979797]">{categoryCounts.get(id) ?? 0}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function DateFilterMenu({ dateFilter, setDateFilter, open, setOpen, rootRef, triggerRef }: {
  dateFilter: DateFilter;
  setDateFilter: (value: DateFilter) => void;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  rootRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}) {
  const options: Array<{ value: DateFilter; label: string }> = [
    { value: 'all', label: '不限时间' },
    { value: 'week', label: '最近一周' },
    { value: 'month', label: '最近一个月' },
    { value: 'quarter', label: '最近三个月' },
  ];

  return (
    <div ref={rootRef} className="relative shrink-0">
      <button ref={triggerRef} type="button" aria-label="按更新时间筛选" title="按更新时间筛选" aria-expanded={open}
        aria-haspopup="true" onClick={() => setOpen((value) => !value)}
        className={'grid size-[44px] place-items-center rounded-[12px] text-[#dedede] transition-colors hover:bg-[#202020] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white '
          + (open || dateFilter !== 'all' ? 'bg-[#202020]' : '')}>
        <Filter size={20} aria-hidden="true" />
      </button>
      {open ? (
        <div role="radiogroup" aria-label="更新时间" className="absolute right-0 top-[calc(100%+10px)] z-30 w-[200px] rounded-[18px] bg-[#252525] p-2 shadow-[0_16px_40px_rgba(0,0,0,.5)]">
          <p className="px-3 pb-1 pt-2 text-[13px] text-[#858585]">更新时间</p>
          {options.map(({ value, label }) => (
            <button key={value} type="button" role="radio" aria-checked={dateFilter === value}
              onClick={() => { setDateFilter(value); setOpen(false); }}
              className="flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 text-left text-[13px] text-[#e6e6e6] transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-white">
              <span className={'grid size-[18px] place-items-center rounded-full border '
                + (dateFilter === value ? 'border-white' : 'border-white/[.32]')}>
                {dateFilter === value ? <span className="size-2 rounded-full bg-white" /> : null}
              </span>
              {label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FolderBrowser({ canvases, status, dateFilter, onOpen, onRetry }: {
  canvases: CanvasSummary[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  dateFilter: DateFilter;
  onOpen: (canvas: CanvasSummary) => void;
  onRetry: () => void;
}) {
  if (status === 'loading' || status === 'idle') {
    return <p role="status" className="py-12 text-center text-[13px] text-[#8b8b8b]">正在加载画布文件夹…</p>;
  }
  if (status === 'error') {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center text-[13px] text-[#a0a0a0]">
        <p>无法加载画布文件夹。</p>
        <button type="button" onClick={onRetry} className="rounded-[9px] bg-white/[.08] px-3 py-2 text-white hover:bg-white/[.13] focus-visible:outline-2 focus-visible:outline-white">重试</button>
      </div>
    );
  }
  if (!canvases.length) {
    return <p role="status" className="py-12 text-center text-[13px] text-[#8b8b8b]">{dateFilter === 'all' ? '暂无画布项目' : '没有符合日期条件的画布'}</p>;
  }
  return (
    <div className="grid grid-cols-3 gap-x-2 gap-y-4">
      {canvases.map((canvas) => <CanvasFolderCard key={canvas.id} canvas={canvas} onClick={() => onOpen(canvas)} />)}
    </div>
  );
}

function CanvasFolderCard({ canvas, onClick }: { canvas: CanvasSummary; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={canvas.title || '未命名项目'}
      aria-label={'打开画布项目 ' + (canvas.title || '未命名项目')}
      className="group min-w-0 rounded-[10px] text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
      <span className="relative block aspect-square overflow-hidden rounded-[12px] bg-[#171717] p-1.5">
        <span className="absolute inset-x-1.5 top-1.5 bottom-4 overflow-hidden rounded-[8px] bg-[#222] transition-transform group-hover:-translate-y-0.5">
          <CanvasPreview preview={canvas.preview} previewMedia={canvas.previewMedia} />
        </span>
        <span className="absolute bottom-1 left-1 right-1 z-10 flex h-[18px] items-center rounded-b-[8px] bg-[#aeb4b7] px-1.5 text-[#4a4f52]">
          <Folder size={15} fill="currentColor" strokeWidth={1.5} aria-hidden="true" />
        </span>
      </span>
      <span className="mt-1.5 block truncate text-[12px] leading-5 text-[#b7b7b7] transition-colors group-hover:text-white">
        {canvas.title || '未命名项目'}
      </span>
    </button>
  );
}

function NodeAssetList({ ungroupedNodes, groupedNodes, hasResults, collapsedGroups, setCollapsedGroups, onLocate, onCreate, actions }: {
  ungroupedNodes: WorkflowNode[];
  groupedNodes: Array<{ group: ReturnType<typeof getWorkflowGroups>[number]; nodes: WorkflowNode[] }>;
  hasResults: boolean;
  collapsedGroups: Record<string, boolean>;
  setCollapsedGroups: (update: (current: Record<string, boolean>) => Record<string, boolean>) => void;
  onLocate?: (node: WorkflowNode) => void;
  onCreate?: (node: WorkflowNode) => void;
  actions?: AssetCardActions;
}) {
  return (
    <>
      {ungroupedNodes.length ? (
        <div className="grid grid-cols-4 gap-x-4 gap-y-5">
          {ungroupedNodes.map((node) => <AssetCard key={node.id} node={node} onLocate={onLocate} onCreate={onCreate} actions={actions} />)}
        </div>
      ) : null}
      {groupedNodes.map(({ group, nodes: members }) => {
        const collapsed = collapsedGroups[group.id] ?? false;
        return (
          <section key={group.id} aria-label={group.name} className="mt-7">
            <button type="button" aria-expanded={!collapsed} aria-controls={'asset-group-' + group.id}
              onClick={() => setCollapsedGroups((current) => ({ ...current, [group.id]: !collapsed }))}
              className="flex min-h-10 w-full items-center gap-3 rounded-[10px] text-left text-[#e8e8e8] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
              {collapsed ? <ChevronRight size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
              <Folder size={20} strokeWidth={1.8} className="shrink-0 text-[#a4aaae]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{group.name}</span>
            </button>
            <div id={'asset-group-' + group.id} hidden={collapsed} className="mt-3 grid grid-cols-4 gap-x-4 gap-y-5">
              {members.map((node) => <AssetCard key={node.id} node={node} onLocate={onLocate} onCreate={onCreate} actions={actions} />)}
            </div>
          </section>
        );
      })}
      {!hasResults ? <p role="status" className="py-12 text-center text-[14px] text-[#8b8b8b]">没有匹配的节点</p> : null}
    </>
  );
}

function AssetCard({ node, onLocate, onCreate, actions }: {
  node: WorkflowNode;
  onLocate?: (node: WorkflowNode) => void;
  onCreate?: (node: WorkflowNode) => void;
  actions?: AssetCardActions;
}) {
  const dragTokenRef = useRef<string | null>(null);
  const media = getCanvasAssetMedia(node);
  const label = nodeLabel(node);
  const draggable = isCanvasAssetDraggable(node);
  const duplicate = onCreate && (actions || draggable) ? () => onCreate(node) : undefined;
  const startDrag = (event: ReactDragEvent<HTMLElement>) => {
    if (!draggable) {
      event.preventDefault();
      return;
    }
    const token = registerCanvasAssetDrag(node);
    dragTokenRef.current = token;
    event.dataTransfer.setData(canvasAssetDragType, token);
    event.dataTransfer.effectAllowed = 'copy';
  };
  const endDrag = () => {
    clearCanvasAssetDrag(dragTokenRef.current);
    dragTokenRef.current = null;
  };
  const content = (
    <>
      <span className="relative block aspect-square overflow-hidden rounded-[13px] bg-[#171717] transition-colors group-hover:bg-[#202020]">
        <AssetThumbnail node={node} media={media} />
      </span>
      <span className="mt-2 block truncate text-[12px] leading-5 text-[#b7b7b7] transition-colors group-hover:text-white" title={label}>
        {label}
      </span>
    </>
  );
  const menuOpen = actions?.openNodeId === node.id;
  return onLocate ? (
    <div className="group relative min-w-0">
      <button type="button" draggable={draggable} onDragStart={startDrag} onDragEnd={endDrag}
        data-canvas-asset-node={node.id} title={label} aria-label={'定位到节点 ' + label}
        onClick={(event) => { if (event.detail < 2) onLocate(node); }} onDoubleClick={duplicate}
        className="block w-full min-w-0 rounded-[12px] text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
        {content}
      </button>
      {actions ? <button type="button" aria-label={label + ' 的操作'} aria-haspopup="menu" aria-expanded={menuOpen}
        aria-controls={menuOpen ? 'canvas-asset-action-menu' : undefined}
        className={'absolute right-1 top-1 grid size-6 place-items-center rounded-[7px] border border-white/15 bg-black/55 text-white transition-opacity hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-white motion-reduce:transition-none [@media(hover:none)]:opacity-100 '
          + (menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100')}
        onClick={(event) => actions.open(node, event.currentTarget)}>
        <MoreHorizontal size={15} strokeWidth={2.2} aria-hidden="true" />
      </button> : null}
    </div>
  ) : (
    <div draggable={draggable} onDragStart={startDrag} onDragEnd={endDrag}
      onDoubleClick={duplicate}
      className={'group min-w-0 rounded-[12px] text-left ' + (draggable ? 'cursor-grab active:cursor-grabbing' : '')}>
      {content}
    </div>
  );
}

function AssetActionPopup({ action, node, canAddToConversation, onClose, onDuplicate, onAddToConversation, onViewReferences, onStartRename, onRename, onDelete }: {
  action: AssetAction;
  node: WorkflowNode;
  canAddToConversation: boolean;
  onClose: (restoreFocus?: boolean) => void;
  onDuplicate: () => void;
  onAddToConversation: () => void;
  onViewReferences: () => void;
  onStartRename: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(() => nodeLabel(node));
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const downloadOperation = useRef<AbortController | null>(null);
  const rename = action.view === 'rename';
  const media = getCanvasAssetMedia(node);
  const text = node.data.kind === 'prompt' ? getPromptNodeText(node) : '';
  const canDownload = Boolean(media?.url || text);

  useEffect(() => () => downloadOperation.current?.abort(), []);

  const download = async () => {
    if (!canDownload || downloadOperation.current) return;
    const operation = new AbortController();
    downloadOperation.current = operation;
    setDownloading(true);
    setDownloadError('');
    try {
      const { prepareImageDownload, saveImageDownload } = await import('@/features/image-generation/download');
      operation.signal.throwIfAborted();
      const name = nodeLabel(node);
      if (text) {
        saveImageDownload({ blob: new Blob([text], { type: 'text/plain;charset=utf-8' }), fileName: `${name}.txt` });
      } else if (media?.kind === 'image') {
        const { generatedImages, storyboardFrames } = node.data;
        const images = generatedImages?.length ? generatedImages
          : storyboardFrames?.length ? storyboardFrames.map(({ media }) => media) : [media];
        const result = await prepareImageDownload(images, name, operation.signal);
        operation.signal.throwIfAborted();
        saveImageDownload(result);
      } else if (media) {
        const response = await fetch(getWorkflowMediaUrl(media), { signal: operation.signal });
        if (!response.ok) throw new Error('读取素材失败，请重试。');
        const blob = await response.blob();
        operation.signal.throwIfAborted();
        if (!blob.size) throw new Error('素材文件为空，请重试。');
        saveImageDownload({ blob, fileName: media.name || name });
      }
      onClose(true);
    } catch (cause) {
      if (!operation.signal.aborted) setDownloadError(cause instanceof Error ? cause.message : '下载失败，请重试。');
    } finally {
      downloadOperation.current = null;
      if (!operation.signal.aborted) setDownloading(false);
    }
  };

  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!popup) return;
    const position = () => {
      const anchor = action.trigger.getBoundingClientRect();
      const width = popup.offsetWidth;
      const height = popup.offsetHeight;
      const left = Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8));
      const below = anchor.bottom + 5;
      const top = below + height <= window.innerHeight - 8 ? below
        : Math.max(8, Math.min(anchor.top - height - 5, window.innerHeight - height - 8));
      popup.style.left = `${left}px`;
      popup.style.top = `${top}px`;
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(popup);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [action.trigger, rename]);

  useLayoutEffect(() => {
    if (rename) {
      nameInput.current?.focus({ preventScroll: true });
      nameInput.current?.select();
    } else {
      popupRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    }
  }, [rename]);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !popupRef.current?.contains(target) && !action.trigger.contains(target)) onClose();
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [action.trigger, onClose]);

  const items = [
    { label: '复制副本', Icon: Copy, run: onDuplicate },
    { label: '添加到对话', Icon: MessageSquarePlus, run: onAddToConversation, disabled: !canAddToConversation },
    { label: '查看引用', Icon: FolderSearch, run: onViewReferences },
    { label: '重命名', Icon: Pencil, run: onStartRename },
    { label: '下载', Icon: downloading ? LoaderCircle : Download, run: () => { void download(); },
      disabled: !canDownload, pending: downloading },
    { label: '删除', Icon: Trash2, run: onDelete, danger: true, disabled: node.deletable === false },
  ];

  return createPortal(
    <div ref={popupRef} id={rename ? undefined : 'canvas-asset-action-menu'} role={rename ? 'group' : 'menu'}
      aria-label={rename ? '重命名素材' : nodeLabel(node) + ' 的操作'}
      className={'canvas-hover-scrollbar fixed z-[140] max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] overflow-y-auto rounded-[13px] border border-white/[.1] bg-[#252525] shadow-[0_12px_36px_rgba(0,0,0,.5)] '
        + (rename ? 'w-60 p-2.5' : 'w-[190px] p-1')}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (rename) return;
        if (event.key === 'Tab') {
          onClose(true);
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
        const index = options.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
        options[next]?.focus();
      }}>
      {rename ? (
        <form onSubmit={(event) => {
          event.preventDefault();
          try { onRename(draft); }
          catch (cause) { setError(cause instanceof Error ? cause.message : '修改名称失败，请重试。'); }
        }}>
          <label className="block text-xs text-ink">
            素材名称
            <input ref={nameInput} value={draft} aria-invalid={Boolean(error)} onChange={(event) => { setDraft(event.currentTarget.value); setError(''); }}
              className="mt-1.5 h-9 w-full rounded-md border border-white/15 bg-black/25 px-2 text-sm text-ink outline-none focus:border-white/50" />
          </label>
          {error ? <p role="alert" className="mt-1.5 text-xs text-danger">{error}</p> : null}
          <div className="mt-2 flex justify-end gap-1">
            <button type="button" onClick={() => onClose(true)} className="rounded-md px-2.5 py-1.5 text-xs text-ink hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">取消</button>
            <button type="submit" className="rounded-md bg-white px-2.5 py-1.5 text-xs text-black hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-white">保存</button>
          </div>
        </form>
      ) : items.map(({ label, Icon, run, disabled, danger, pending }) => (
        <div key={label} role="none" className={danger ? 'mt-1 border-t border-white/[.08] pt-1' : undefined}>
          <button type="button" role="menuitem" tabIndex={-1} disabled={disabled} aria-disabled={pending || undefined} onClick={run}
            className={'flex min-h-9 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px] focus-visible:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/60 enabled:hover:bg-white/10 disabled:opacity-40 '
              + (danger ? 'text-danger' : 'text-white')}>
            <Icon size={16} className={pending ? 'shrink-0 animate-spin motion-reduce:animate-none' : 'shrink-0'} aria-hidden="true" />
            {pending ? '下载中…' : label}
          </button>
          {label === '下载' && downloadError ? <p role="alert" className="px-2.5 py-1 text-xs text-danger">{downloadError}</p> : null}
        </div>
      ))}
    </div>, document.body,
  );
}
