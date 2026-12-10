'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent as ReactChangeEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  addEdge, Background, BackgroundVariant, MarkerType, MiniMap, ReactFlow, ReactFlowProvider, SelectionMode,
  useEdgesState, useNodesState, useReactFlow,
  type Connection, type EdgeChange, type NodeChange, type OnConnectEnd, type Viewport,
} from '@xyflow/react';
import {
  ArrowLeft, Check, ChevronDown, ChevronRight, Copy, Eye, EyeOff, Grid3X3, LoaderCircle, Minus, Plus, Redo2, Scan, Undo2,
} from 'lucide-react';
import { AgentPanel, type AgentComposerReference } from '@/components/agent/AgentPanel';
import agentPanelStyles from '@/components/agent/AgentPanel.module.css';
import { CanvasAssetManager } from '@/components/canvas/CanvasAssetManager';
import { Iconfont } from '@/components/Iconfont';
import { AccountControls } from '@/components/workspace/AccountControls';
import { CanvasPreview } from '@/components/workspace/CanvasPreview';
import { clearAuthenticatedAccount } from '@/features/auth/auth-store';
import { createNodeData, nodePalette } from '@/components/canvas/node-palette';
import { nodeTypes } from '@/components/canvas/WorkflowNode';
import { WorkflowNodeIcon } from '@/components/canvas/WorkflowNodeIcon';
import { WorkflowNodeRenameContext } from '@/components/canvas/WorkflowNodeName';
import { WorkflowNodeActionContext } from '@/components/canvas/nodes/shared/WorkflowNodeActions';
import { getNextTextNodeTitle, renameWorkflowNode, replaceReferenceName } from '@/lib/workflow-node-names';
import { WorkflowEdgeLine } from '@/components/canvas/WorkflowEdge';
import { ToolRail } from '@/components/canvas/ToolRail';
import { OpenMaterialPickerContext, createMaterialData, prepareMaterialFiles, uploadMaterials } from '@/components/canvas/nodes/material/material-import';
import { CanvasRippleLayer, type CanvasRippleHandle } from '@/components/canvas/CanvasRippleLayer';
import { CanvasGroupsLayer } from '@/components/canvas/CanvasGroupsLayer';
import canvasGroupStyles from '@/components/canvas/CanvasGroupsLayer.module.css';
import { canvasGrid } from '@/components/canvas/canvas-grid';
import { GenerationHistory } from '@/components/canvas/GenerationHistory';
import { findHistoryNode, historyMedia, restoreHistoryNode } from '@/features/generation-history/history';
import { useGenerationHistory } from '@/features/generation-history/use-generation-history';
import type { GenerationHistoryEntry } from '@/features/generation-history/types';
import { arrangeWorkflowNodes, canvasAssetDragType, duplicateWorkflowSelection, getWorkflowBounds, isCanvasAssetDraggable } from '@/lib/workflow-operations';
import { readCanvasAssetDrag } from '@/lib/canvas-asset-drag';
import { getCanvasAssetMedia, syncWorkflowReferenceAssets } from '@/lib/workflow-reference-assets';
import { getPromptNodeText } from '@/lib/workflow-prompts';
import { createWorkflowGroup, getWorkflowGroups, moveWorkflowGroup, renameWorkflowGroup, resizeWorkflowGroup, syncWorkflowGroupMembership, ungroupWorkflow } from '@/lib/workflow-groups';
import { storageUploadAccept } from '@/lib/storage-upload-files';
import type { AgentMessage, AgentSession, WorkflowEdge, WorkflowGroupBounds, WorkflowMediaAsset, WorkflowNode, WorkflowNodeKind, WorkflowSnapshot } from '@/lib/workflow-types';
import type { AgentChatModelId, AgentChatModelOption } from '@/lib/agent-models';
import type { CanvasDocument, CanvasSummary } from '@/features/workspaces/types';
import { createAgentSession, defaultCanvasTitle } from '@/features/workspaces/types';
import { CanvasMediaSession, listCanvases, createCanvas } from '@/features/workspaces/canvas-repository';
import { useCanvasAutosave } from '@/features/workspaces/use-canvas-autosave';
import { useAgentMaterials } from '@/features/agent/use-agent-materials';
import { getAgentTaskNodeIds } from '@/features/agent/workflows';
import { collectAgentAssets, imageAssetKey } from '@/features/agent/images';
import { useAgentController } from '@/features/agent/use-agent-controller';
import { useAgentGenerationSettings } from '@/features/agent/use-agent-generation-settings';
import assetManagerStyles from '@/components/canvas/CanvasAssetManager.module.css';

const arrowMarker = { type: MarkerType.ArrowClosed, color: 'rgba(255, 255, 255, 0.58)', width: 16, height: 16 };
const edgeTypes = { workflow: WorkflowEdgeLine };
const minAutoFitZoom = 0.35;
const panelGapByNodeKind: Record<WorkflowNodeKind, number> = {
  prompt: 18, material: 18, llm: 18, image: 22, panorama: 22, draw: 18, storyboard: 18, motion: 18, video: 18, agent: 18,
};
const hideNodeConfig = (items: WorkflowNode[]) => items.map((node) => node.data.configOpen
  ? { ...node, data: { ...node.data, configOpen: false } }
  : node);
const hideAndClearNodeSelection = (items: WorkflowNode[]) => hideNodeConfig(items).map((node) => node.selected
  ? { ...node, selected: false }
  : node);
const isEditableShortcutTarget = (target: EventTarget | null) => target instanceof HTMLElement
  && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
const reactFlowClasses = [
  'h-full w-full bg-transparent',
  '[--xy-background-color:var(--color-canvas)]',
  '[&_.react-flow\\_\\_pane]:cursor-grab',
  '[&_.react-flow\\_\\_pane:active]:cursor-grabbing',
].join(' ');
const canvasControlButtonClasses = 'grid size-7 shrink-0 place-items-center rounded-lg border border-white/[.09] bg-white/[.035] text-[#e7e9eb] transition-colors hover:border-white/25 hover:bg-white/[.09] hover:text-white active:scale-[.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white';

type CanvasContextMenu = {
  left: number;
  top: number;
  flowPosition: { x: number; y: number };
  nodeList?: boolean;
  selectionNodeIds?: string[];
  groupId?: string;
  pendingConnection?: { nodeId: string; handleId: string | null; handleType: 'source' | 'target' };
};

type NodePointerGesture = {
  nodeId: string;
  startX: number;
  startY: number;
  moved: boolean;
};

type GroupContextMenuPoint = { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void };

type MaterialPickerTarget = {
  nodeId?: string;
  position?: { x: number; y: number };
  connection?: CanvasContextMenu['pendingConnection'];
};

type CanvasEditorProps = { account: string; initialCanvas: CanvasDocument; mediaSession: CanvasMediaSession; chatModels: AgentChatModelOption[] };

const normalizeCanvasNodes = (items: WorkflowNode[]) => items.map((node) => node.data.kind === 'prompt'
  ? { ...node, dragHandle: undefined, data: node.data.title === '提示词' ? { ...node.data, title: '文本' } : node.data }
  : node);

function getFirstAgentWorkflowTask(messages: AgentMessage[]) {
  return messages.flatMap((message) => message.workflow ? [message.workflow] : message.workflows ?? [])[0];
}

function CanvasEditorContent({ account, initialCanvas, mediaSession, chatModels }: CanvasEditorProps) {
  const router = useRouter();
  const flow = useReactFlow<WorkflowNode>();
  const [selectedChatModel, setSelectedChatModel] = useState<AgentChatModelId>();
  const chatModel = chatModels.find(({ id }) => id === selectedChatModel) ?? chatModels[0];
  const [viewport, setViewport] = useState<Viewport>(initialCanvas.viewport);
  const [nodes, setNodes, onNodesChange] = useNodesState<WorkflowNode>(normalizeCanvasNodes(initialCanvas.nodes));
  const { entries: generationHistory, capture: captureGenerationHistory } = useGenerationHistory(nodes, initialCanvas.generationHistory);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialCanvas.edges);
  const [connectionsVisible, setConnectionsVisible] = useState(true);
  useEffect(() => {
    setNodes((current) => syncWorkflowReferenceAssets(current, edges));
  }, [edges, nodes, setNodes]);
  const [title, setTitle] = useState(initialCanvas.title);
  const [canvasMenuOpen, setCanvasMenuOpen] = useState(false);
  const [assetManagerOpen, setAssetManagerOpen] = useState(false);
  const [canvasSummaries, setCanvasSummaries] = useState<CanvasSummary[]>([]);
  const [canvasListStatus, setCanvasListStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [canvasListAttempt, setCanvasListAttempt] = useState(0);
  const [canvasSwitching, setCanvasSwitching] = useState(false);
  const canvasMenuRef = useRef<HTMLDivElement>(null);
  const canvasMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const assetManagerTriggerRef = useRef<HTMLButtonElement>(null);
  const canvasHeaderActionsRef = useRef<HTMLDivElement>(null);
  const canvasMetaRef = useRef<HTMLDivElement>(null);
  const canvasTitleInputRef = useRef<HTMLInputElement>(null);
  const [canvasTitleInputWidth, setCanvasTitleInputWidth] = useState(100);
  const [leaving, setLeaving] = useState(false);
  const [navigationError, setNavigationError] = useState<'return' | 'signOut' | 'canvas' | null>(null);
  const initialAgentSession = useMemo(() => initialCanvas.agentSessions?.find((session) => session.id === initialCanvas.activeAgentSessionId)
    ?? initialCanvas.agentSessions?.[0] ?? createAgentSession(initialCanvas,
      getFirstAgentWorkflowTask(initialCanvas.messages)?.plan.title.trim() || '新会话'), [initialCanvas]);
  const [agentSessions, setAgentSessions] = useState<AgentSession[]>(() => {
    const savedSessions = initialCanvas.agentSessions ?? [];
    const establishedSessions = savedSessions.filter((session) => session.messages.some((message) => message.role === 'user'));
    if (savedSessions.length) return establishedSessions;
    return initialAgentSession.messages.some((message) => message.role === 'user') ? [initialAgentSession] : [];
  });
  const [agentSessionDraft, setAgentSessionDraft] = useState<AgentSession | null>(() => {
    const savedSessions = initialCanvas.agentSessions ?? [];
    const activeSavedSession = savedSessions.find((session) => session.id === initialCanvas.activeAgentSessionId) ?? savedSessions[0];
    if (activeSavedSession && !activeSavedSession.messages.some((message) => message.role === 'user')) return activeSavedSession;
    if (savedSessions.length || initialAgentSession.messages.some((message) => message.role === 'user')) return null;
    return initialAgentSession;
  });
  const [activeAgentSessionId, setActiveAgentSessionId] = useState(initialAgentSession.id);
  const [agentOpen, setAgentOpen] = useState(initialCanvas.agentOpen);
  const [composerReferences, setComposerReferences] = useState<{ sessionId: string; items: AgentComposerReference[] } | null>(null);
  const [agentDockedBottom, setAgentDockedBottom] = useState(false);
  const sideAgentOpen = agentOpen && !agentDockedBottom;
  const [prompt, setPrompt] = useState(initialAgentSession.agentPrompt);
  const [messages, setMessages] = useState<AgentMessage[]>(initialAgentSession.messages);
  const agentGeneration = useAgentGenerationSettings(initialAgentSession.agentGenerationSettings);
  const agentMaterials = useAgentMaterials(initialAgentSession.agentAttachments);
  const savedAgentAttachments = useMemo(() => agentMaterials.attachments.filter((attachment) =>
    !attachment.uploadStatus && !attachment.url.startsWith('blob:')),
  [agentMaterials.attachments]);
  const [agentImageAliases, setAgentImageAliases] = useState<Record<string, string>>(initialAgentSession.agentImageAliases ?? {});
  const agentImages = useMemo(() => collectAgentAssets(nodes, messages, agentMaterials.attachments, agentImageAliases), [nodes, messages, agentMaterials.attachments, agentImageAliases]);
  const agentReferencesByMedia = useMemo(() => new Map(agentImages.filter((image) => image.canReference)
    .map((image) => [imageAssetKey(image.media), image])), [agentImages]);
  const getCanvasAssetReference = (node: WorkflowNode): AgentComposerReference | undefined => {
    if (node.data.kind === 'prompt') {
      const content = getPromptNodeText(node);
      return content ? { kind: 'text', reference: { nodeId: node.id, title: node.data.title || '文本', content } } : undefined;
    }
    const media = getCanvasAssetMedia(node) ?? node.data.motionCaptureInputMedia;
    if (!media || media.uploadStatus) return;
    const candidate = agentReferencesByMedia.get(imageAssetKey(media));
    if (candidate) return { kind: 'media', candidate };
  };
  const addCanvasAssetToConversation = (node: WorkflowNode) => {
    const reference = getCanvasAssetReference(node);
    if (!reference) return;
    setComposerReferences((current) => ({ sessionId: activeAgentSessionId,
      items: [...(current?.sessionId === activeAgentSessionId ? current.items : []), reference] }));
    setAgentOpen(true);
  };
  const clearComposerReferences = useCallback((batch: NonNullable<typeof composerReferences>) => {
    setComposerReferences((current) => current === batch ? null : current);
  }, []);
  useEffect(() => {
    const added = agentImages.filter((image) => agentImageAliases[imageAssetKey(image.media)] !== image.referenceName);
    if (added.length) {
      setPrompt((current) => added.reduce((text, image) => {
        const previous = agentImageAliases[imageAssetKey(image.media)];
        return previous ? replaceReferenceName(text, previous, image.referenceName) : text;
      }, current));
      setAgentImageAliases((current) => ({ ...current, ...Object.fromEntries(added.map((image) => [imageAssetKey(image.media), image.referenceName])) }));
    }
  }, [agentImages, agentImageAliases]);
  const canvasDocument = useMemo<CanvasDocument>(() => {
    const sessions = agentSessions.map((session) => session.id === activeAgentSessionId ? {
      ...session, messages, agentPrompt: prompt, agentAttachments: savedAgentAttachments,
      agentImageAliases, agentGenerationSettings: agentGeneration.settings,
    } : session);
    return { ...initialCanvas, title, nodes, edges, messages, generationHistory, agentOpen, agentPrompt: prompt,
      agentAttachments: savedAgentAttachments, agentImageAliases, agentGenerationSettings: agentGeneration.settings,
      agentSessions: sessions, activeAgentSessionId, viewport: { x: viewport.x, y: viewport.y, zoom: viewport.zoom } };
  }, [initialCanvas, title, nodes, edges, messages, generationHistory, agentOpen, prompt, savedAgentAttachments, agentImageAliases, agentGeneration.settings, agentSessions, activeAgentSessionId, viewport.x, viewport.y, viewport.zoom]);
  const autosave = useCanvasAutosave(canvasDocument, mediaSession);
  useLayoutEffect(() => {
    const input = canvasTitleInputRef.current;
    if (!input) return;
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return;

    const measureTitle = () => {
      const styles = window.getComputedStyle(input);
      context.font = `${styles.fontStyle} ${styles.fontWeight} ${styles.fontSize} ${styles.fontFamily}`;
      const characters = Array.from(input.value || ' ');
      const letterSpacing = Number.parseFloat(styles.letterSpacing);
      const textWidth = context.measureText(input.value || ' ').width
        + Math.max(0, characters.length - 1) * (Number.isFinite(letterSpacing) ? letterSpacing : 0);
      const horizontalPadding = Number.parseFloat(styles.paddingLeft) + Number.parseFloat(styles.paddingRight);
      const reservedWidth = (canvasMenuTriggerRef.current?.offsetWidth ?? 32)
        + (assetManagerTriggerRef.current?.offsetWidth ?? 120)
        + (canvasMetaRef.current?.offsetWidth ?? 84)
        + (canvasHeaderActionsRef.current?.offsetWidth ?? 180)
        + 42;
      const availableWidth = Math.max(48, (canvasMenuRef.current?.clientWidth ?? 360) - reservedWidth);
      const nextWidth = Math.min(Math.ceil(textWidth + horizontalPadding), availableWidth);
      setCanvasTitleInputWidth((currentWidth) => currentWidth === nextWidth ? currentWidth : nextWidth);
    };

    measureTitle();
    const observer = new ResizeObserver(measureTitle);
    if (canvasMenuRef.current) observer.observe(canvasMenuRef.current);
    if (canvasHeaderActionsRef.current) observer.observe(canvasHeaderActionsRef.current);
    return () => observer.disconnect();
  }, [assetManagerOpen, title]);
  useEffect(() => {
    if (!canvasMenuOpen) return;
    let active = true;
    setCanvasListStatus('loading');
    void listCanvases().then((items) => {
      if (!active) return;
      setCanvasSummaries(items);
      setCanvasListStatus('ready');
    }).catch(() => {
      if (active) setCanvasListStatus('error');
    });
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !canvasMenuRef.current?.contains(event.target)) setCanvasMenuOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => { active = false; document.removeEventListener('pointerdown', close, true); };
  }, [canvasMenuOpen, canvasListAttempt]);
  const returnToWorkbench = async () => {
    if (leaving) return;
    setLeaving(true);
    setNavigationError(null);
    try {
      if (await autosave.flush()) router.push('/canvases');
    } catch {
      setNavigationError('return');
    } finally {
      setLeaving(false);
    }
  };
  const switchCanvas = async (canvasId: string) => {
    if (canvasId === initialCanvas.id) { setCanvasMenuOpen(false); return; }
    if (canvasSwitching) return;
    setCanvasSwitching(true);
    try {
      if (!(await autosave.flush())) return;
      router.push(`/canvas/${canvasId}`);
    } catch {
      setNavigationError('canvas');
    } finally {
      setCanvasSwitching(false);
      setCanvasMenuOpen(false);
    }
  };
  const createNewCanvas = async () => {
    if (canvasSwitching) return;
    setCanvasSwitching(true);
    try {
      if (!(await autosave.flush())) return;
      const canvas = await createCanvas();
      router.push(`/canvas/${canvas.id}`);
    } catch {
      setNavigationError('canvas');
    } finally {
      setCanvasSwitching(false);
      setCanvasMenuOpen(false);
    }
  };
  const signOut = async () => {
    if (leaving) return;
    setLeaving(true);
    setNavigationError(null);
    try {
      if (await autosave.flush()) {
        await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
        clearAuthenticatedAccount();
      }
    } catch {
      setNavigationError('signOut');
    } finally {
      setLeaving(false);
    }
  };
  const [history, setHistory] = useState<WorkflowSnapshot[]>([]);
  const [future, setFuture] = useState<WorkflowSnapshot[]>([]);
  const [miniMapVisible, setMiniMapVisible] = useState(false);
  const miniMapContainer = useRef<HTMLDivElement>(null);
  const [miniMapWidth, setMiniMapWidth] = useState(174);
  useLayoutEffect(() => {
    const container = miniMapContainer.current;
    if (!container) return;
    const updateSize = () => {
      if (container.clientWidth > 2) setMiniMapWidth(container.clientWidth - 2);
    };
    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    return () => observer.disconnect();
  }, [miniMapVisible]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const groups = useMemo(() => getWorkflowGroups(nodes), [nodes]);
  const nodePointerGestureRef = useRef<NodePointerGesture | null>(null);
  const suppressNodeClickAfterDragRef = useRef(false);
  const [contextMenu, setContextMenu] = useState<CanvasContextMenu | null>(null);
  const [nodeOptionsOpen, setNodeOptionsOpen] = useState(false);
  const [nodeOptionsPosition, setNodeOptionsPosition] = useState({ left: 0, top: 0, side: 'right' as 'left' | 'right' });
  const canvasSectionRef = useRef<HTMLElement | null>(null);
  const rippleRef = useRef<CanvasRippleHandle>(null);
  const previousNodeIdsRef = useRef(new Set(initialCanvas.nodes.map((node) => node.id)));
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const mainMenuRef = useRef<HTMLDivElement | null>(null);
  const nodeOptionsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const nodeOptionsMenuRef = useRef<HTMLDivElement | null>(null);
  const nodeOptionsCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusNodeOptionsRef = useRef(false);
  const newNodeCentersRef = useRef(new Map<string, { x: number; y: number }>());
  const materialPickerRef = useRef<HTMLInputElement>(null);
  const pendingMaterialPickerRef = useRef<MaterialPickerTarget | null>(null);
  const materialUploadControllersRef = useRef(new Set<AbortController>());
  const [materialImportFeedback, setMaterialImportFeedback] = useState<{ message: string; error: boolean } | null>(null);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedNodeKind = selectedNode?.data.kind;
  const selectedNodeWidth = selectedNode?.measured?.width;
  const selectedNodeHeight = selectedNode?.measured?.height;

  useEffect(() => {
    const previousIds = previousNodeIdsRef.current;
    for (const node of nodes) {
      if (!previousIds.has(node.id)) rippleRef.current?.emit({ nodeId: node.id });
    }
    previousNodeIdsRef.current = new Set(nodes.map((node) => node.id));
  }, [nodes]);

  useLayoutEffect(() => {
    if (!contextMenu || !mainMenuRef.current) return;
    const positionMenus = () => {
      const mainMenu = mainMenuRef.current;
      if (!mainMenu) return;
      const rect = mainMenu.getBoundingClientRect();
      let left = Math.max(8, Math.min(contextMenu.left, window.innerWidth - rect.width - 8));
      const top = Math.max(8, Math.min(contextMenu.top, window.innerHeight - rect.height - 8));
      const submenu = nodeOptionsMenuRef.current;
      const trigger = nodeOptionsTriggerRef.current;
      if (nodeOptionsOpen && submenu && trigger) {
        const submenuBounds = submenu.getBoundingClientRect();
        const triggerBounds = trigger.getBoundingClientRect();
        const side = left + rect.width + 8 + submenuBounds.width <= window.innerWidth - 8 ? 'right'
          : left - submenuBounds.width - 8 >= 8 ? 'left'
          : left < window.innerWidth / 2 ? 'right' : 'left';
        left = side === 'right'
          ? Math.min(left, window.innerWidth - rect.width - submenuBounds.width - 16)
          : Math.max(left, submenuBounds.width + 16);
        const submenuLeft = side === 'right' ? left + rect.width : left - submenuBounds.width - 8;
        const submenuTop = Math.max(8, Math.min(triggerBounds.top + top - rect.top, window.innerHeight - submenuBounds.height - 8));
        setNodeOptionsPosition((current) => current.left === submenuLeft && current.top === submenuTop && current.side === side
          ? current : { left: submenuLeft, top: submenuTop, side });
      }
      if (left !== contextMenu.left || top !== contextMenu.top) {
        setContextMenu((current) => current ? { ...current, left, top } : current);
      }
      if (focusNodeOptionsRef.current && submenu) {
        focusNodeOptionsRef.current = false;
        submenu.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
      }
    };
    positionMenus();
    window.addEventListener('resize', positionMenus);
    return () => window.removeEventListener('resize', positionMenus);
  }, [contextMenu, nodeOptionsOpen]);

  useEffect(() => {
    if (!contextMenu) return;
    if (!contextMenuRef.current?.contains(document.activeElement)) {
      mainMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (!contextMenuRef.current?.contains(event.target as Node)) setContextMenu(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setContextMenu(null);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [contextMenu]);

  useEffect(() => () => {
    if (nodeOptionsCloseTimerRef.current) clearTimeout(nodeOptionsCloseTimerRef.current);
  }, []);

  const keepNodeOptionsOpen = () => {
    if (nodeOptionsCloseTimerRef.current) clearTimeout(nodeOptionsCloseTimerRef.current);
    nodeOptionsCloseTimerRef.current = null;
  };
  const openNodeOptions = (focusFirst = false) => {
    keepNodeOptionsOpen();
    if (focusFirst && nodeOptionsOpen && nodeOptionsMenuRef.current) {
      nodeOptionsMenuRef.current.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    } else {
      focusNodeOptionsRef.current = focusFirst;
      setNodeOptionsOpen(true);
    }
  };
  const scheduleCloseNodeOptions = () => {
    keepNodeOptionsOpen();
    nodeOptionsCloseTimerRef.current = setTimeout(() => {
      nodeOptionsCloseTimerRef.current = null;
      setNodeOptionsOpen(false);
    }, 160);
  };

  useEffect(() => {
    if (!selectedNodeId) return;
    const section = canvasSectionRef.current;
    if (!section) return;

    let disposed = false;
    let animationFrame = 0;
    let attempts = 0;

    const fitSelectionOnce = () => {
      if (disposed) return;

      const root = section.querySelector<HTMLElement>('.react-flow');
      const escapedId = CSS.escape(selectedNodeId);
      const nodeElement = root?.querySelector<HTMLElement>(`.react-flow__node[data-id="${escapedId}"]`);
      if (nodeElement?.querySelector('[data-image-tool-preview]')) return;
      const toolbarElement = root?.querySelector<HTMLElement>(`.react-flow__node-toolbar[data-id~="${escapedId}"]`);
      const panelElement = toolbarElement?.querySelector<HTMLElement>('[data-node-config-panel]');

      if (!root || !nodeElement || !toolbarElement || !panelElement) {
        if (attempts++ < 12) scheduleFit(1);
        return;
      }

      const rootRect = root.getBoundingClientRect();
      const nodeRect = nodeElement.getBoundingClientRect();
      panelElement.style.maxHeight = '';
      let panelRect = panelElement.getBoundingClientRect();
      const controls = document.querySelector<HTMLElement>('[data-canvas-controls]');
      const controlsRect = controls?.getBoundingClientRect();
      const leftOverlayRect = document.querySelector<HTMLElement>('[data-canvas-overlay="left"]')?.getBoundingClientRect();
      const topOverlayRect = document.querySelector<HTMLElement>('[data-canvas-overlay="top"]')?.getBoundingClientRect();
      const overlayGutter = window.innerWidth > 760 ? 16 : 0;
      const overlayLeft = Math.max(rootRect.left + 24, (leftOverlayRect?.right ?? rootRect.left) + overlayGutter);
      const right = rootRect.right - 24;
      const canFitPanelBesideLeftOverlay = right - overlayLeft >= Math.min(panelRect.width, rootRect.width - 48);
      const safeBounds = {
        left: canFitPanelBesideLeftOverlay ? overlayLeft : rootRect.left + 24,
        right,
        top: Math.max(rootRect.top + 24, (topOverlayRect?.bottom ?? rootRect.top) + 16),
        bottom: controlsRect?.height ? Math.min(rootRect.bottom - 40, controlsRect.top - 16) : rootRect.bottom - 40,
      };
      const safeWidth = safeBounds.right - safeBounds.left;
      const safeHeight = safeBounds.bottom - safeBounds.top;
      if (safeWidth <= 0 || safeHeight <= 0) return;

      const fallbackGap = selectedNodeKind ? panelGapByNodeKind[selectedNodeKind] : 18;
      const measuredGap = panelRect.top - nodeRect.bottom;
      const gap = measuredGap > 0 ? measuredGap : fallbackGap;
      const initialBounds = {
        left: Math.min(nodeRect.left, panelRect.left),
        right: Math.max(nodeRect.right, panelRect.right),
        top: nodeRect.top,
        bottom: panelRect.bottom,
      };
      const viewport = flow.getViewport();
      const fittingRatios = [1];
      const availableNodeHeight = safeHeight - panelRect.height - gap;
      if (nodeRect.height > availableNodeHeight && nodeRect.height > 0) {
        fittingRatios.push(availableNodeHeight / nodeRect.height);
      }
      const nodeWidth = nodeRect.width;
      if (initialBounds.right - initialBounds.left > safeWidth && nodeWidth > panelRect.width) {
        fittingRatios.push(safeWidth / nodeWidth);
      }

      const scale = Math.max(0, Math.min(...fittingRatios));
      const nextZoom = Math.max(minAutoFitZoom, viewport.zoom * scale);
      const availablePanelHeight = safeHeight - gap - nodeRect.height * (nextZoom / viewport.zoom);
      if (panelRect.height > availablePanelHeight) {
        panelElement.style.maxHeight = `${Math.max(80, Math.floor(availablePanelHeight))}px`;
        panelRect = panelElement.getBoundingClientRect();
      }
      const currentBounds = {
        left: Math.min(nodeRect.left, panelRect.left),
        right: Math.max(nodeRect.right, panelRect.right),
        top: nodeRect.top,
        bottom: panelRect.bottom,
      };
      const needsViewportAdjustment = nextZoom < viewport.zoom - 0.005
        || currentBounds.left < safeBounds.left
        || currentBounds.right > safeBounds.right
        || currentBounds.top < safeBounds.top
        || currentBounds.bottom > safeBounds.bottom;
      if (!needsViewportAdjustment) return;

      const nodeCenterX = nodeRect.left + nodeRect.width / 2 - rootRect.left;
      const nodeCenterY = nodeRect.top + nodeRect.height / 2 - rootRect.top;
      const worldCenterX = (nodeCenterX - viewport.x) / viewport.zoom;
      const worldCenterY = (nodeCenterY - viewport.y) / viewport.zoom;
      const targetNodeCenterX = (safeBounds.left + safeBounds.right) / 2 - rootRect.left;
      const targetNodeCenterY = (safeBounds.top + safeBounds.bottom) / 2 - rootRect.top - (panelRect.height + gap) / 2;

      void flow.setViewport({
        x: targetNodeCenterX - worldCenterX * nextZoom,
        y: targetNodeCenterY - worldCenterY * nextZoom,
        zoom: nextZoom,
      }, { duration: 260 });
    };

    const scheduleFit = (frames = 2) => {
      if (disposed) return;
      window.cancelAnimationFrame(animationFrame);
      const waitForLayout = (remaining: number) => {
        animationFrame = window.requestAnimationFrame(() => {
          if (remaining > 1) waitForLayout(remaining - 1);
          else fitSelectionOnce();
        });
      };
      waitForLayout(frames);
    };

    scheduleFit();
    const handleResize = () => scheduleFit();
    window.addEventListener('resize', handleResize);
    return () => {
      disposed = true;
      window.cancelAnimationFrame(animationFrame);
      window.removeEventListener('resize', handleResize);
    };
  }, [flow, selectedNodeId, selectedNodeKind, selectedNodeWidth, selectedNodeHeight]);

  const saveHistory = useCallback(() => {
    captureGenerationHistory(flow.getNodes());
    setHistory((items) => [...items.slice(-14), { nodes: hideNodeConfig(flow.getNodes()), edges: flow.getEdges() }]);
    setFuture([]);
  }, [flow, captureGenerationHistory]);

  const selectCreatedActionNode = useCallback((nodeIds: string[], openConfig = true) => {
    const nodeId = nodeIds.at(-1);
    if (!nodeId) return;
    setSelectedGroupId(null);
    setSelectedNodeId(nodeId);
    setNodes((current) => current.map((node) => {
      const selected = node.id === nodeId;
      return { ...node, selected, data: { ...node.data, configOpen: selected && openConfig } };
    }));
  }, [setNodes]);
  const workflowNodeActionContext = useMemo(() => ({ beforeCreate: saveHistory, onCreated: selectCreatedActionNode }),
    [saveHistory, selectCreatedActionNode]);

  const renameNode = useCallback((id: string, name: string, field?: 'title' | 'referenceName') => {
    const current = flow.getNodes();
    const next = renameWorkflowNode(current, flow.getEdges(), id, name, field);
    if (next === current) return;
    const renamed = next.find((node) => node.id === id)!;
    if ((renamed.data.kind === 'material' || field === 'referenceName') && agentImages.some((image) =>
      image.referenceName.toLocaleLowerCase() === renamed.data.referenceName?.toLocaleLowerCase()
      && (!renamed.data.media || imageAssetKey(image.media) !== imageAssetKey(renamed.data.media)))) {
      throw new Error('引用名称已被使用，请换一个名称。');
    }
    saveHistory();
    setSelectedNodeId(null);
    setNodes(hideNodeConfig(next));
  }, [agentImages, flow, saveHistory, setNodes]);

  const closeNodeConfig = useCallback(() => {
    setSelectedNodeId(null);
    setSelectedGroupId(null);
    setNodes(hideNodeConfig);
  }, [setNodes]);

  useEffect(() => {
    if (!materialImportFeedback) return;
    const timer = window.setTimeout(() => setMaterialImportFeedback(null), 5000);
    return () => window.clearTimeout(timer);
  }, [materialImportFeedback]);

  useEffect(() => () => {
    materialUploadControllersRef.current.forEach((controller) => controller.abort());
    materialUploadControllersRef.current.clear();
  }, []);

  const handleNodesChange = useCallback((changes: NodeChange<WorkflowNode>[]) => {
    if (changes.some((change) => change.type === 'remove')) saveHistory();
    const positionedChanges = [...changes];
    for (const change of changes) {
      if (!('id' in change)) continue;
      const center = newNodeCentersRef.current.get(change.id);
      if (!center) continue;
      if (change.type === 'dimensions' && change.dimensions?.width && change.dimensions.height) {
        // Correct the initial estimate once, using the node's actual rendered size.
        positionedChanges.push({ type: 'position', id: change.id, position: {
          x: center.x - change.dimensions.width / 2,
          y: center.y - change.dimensions.height / 2,
        } });
        newNodeCentersRef.current.delete(change.id);
      } else if (change.type === 'remove' || change.type === 'position') {
        newNodeCentersRef.current.delete(change.id);
      }
    }
    onNodesChange(positionedChanges);
  }, [onNodesChange, saveHistory]);

  const handleEdgesChange = useCallback((changes: EdgeChange[]) => {
    if (changes.some((change) => change.type === 'remove')) saveHistory();
    onEdgesChange(changes);
  }, [onEdgesChange, saveHistory]);

  const handleConnect = useCallback((connection: Connection) => {
    if (connection.source === connection.target || flow.getEdges().some((edge) => edge.source === connection.source
      && edge.target === connection.target && (edge.sourceHandle ?? null) === connection.sourceHandle
      && (edge.targetHandle ?? null) === connection.targetHandle)) return;
    saveHistory();
    setEdges((current) => addEdge({ ...connection, type: 'workflow', markerEnd: arrowMarker }, current));
  }, [flow, saveHistory, setEdges]);

  const handleConnectStart = useCallback(() => {
    setContextMenu(null);
    suppressNodeClickAfterDragRef.current = true;
    if (nodePointerGestureRef.current) nodePointerGestureRef.current.moved = true;
    closeNodeConfig();
  }, [closeNodeConfig]);

  const handleConnectEnd = useCallback<OnConnectEnd>((event, connection) => {
    if (connection.isValid || !connection.fromNode || !connection.fromHandle || event.type === 'touchcancel') return;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!point) return;
    const element = document.elementFromPoint(point.clientX, point.clientY);
    // Only offer creation on the canvas, not over a node, overlay, or outside the editor.
    if (!element?.closest('.react-flow__pane') || element.closest('.react-flow__node, .react-flow__edge, .react-flow__panel')) return;
    setNodeOptionsOpen(false);
    setContextMenu({
      left: point.clientX,
      top: point.clientY,
      flowPosition: flow.screenToFlowPosition({ x: point.clientX, y: point.clientY }),
      pendingConnection: { nodeId: connection.fromNode.id, handleId: connection.fromHandle.id ?? null, handleType: connection.fromHandle.type },
    });
  }, [flow]);

  const handleCanvasPointerDownCapture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    suppressNodeClickAfterDragRef.current = false;
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>('.react-flow__node[data-id]')
      : null;
    const nodeId = target?.dataset.id;
    nodePointerGestureRef.current = nodeId
      ? { nodeId, startX: event.clientX, startY: event.clientY, moved: false }
      : null;
  }, []);

  const handleCanvasMouseDownCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    suppressNodeClickAfterDragRef.current = false;
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>('.react-flow__node[data-id]')
      : null;
    const nodeId = target?.dataset.id;
    nodePointerGestureRef.current = nodeId
      ? { nodeId, startX: event.clientX, startY: event.clientY, moved: false }
      : null;
  }, []);

  const handleCanvasPointerMoveCapture = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const gesture = nodePointerGestureRef.current;
    if (!gesture || gesture.moved) return;
    if (Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 4) {
      gesture.moved = true;
    }
  }, []);

  const handleCanvasMouseMoveCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    const gesture = nodePointerGestureRef.current;
    if (!gesture || gesture.moved) return;
    if (Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 4) {
      gesture.moved = true;
    }
  }, []);

  const handleNodeDragStart = useCallback(() => {
    suppressNodeClickAfterDragRef.current = true;
    saveHistory();
    closeNodeConfig();
  }, [closeNodeConfig, saveHistory]);

  const handleNodeClick = useCallback((event: ReactMouseEvent, node: WorkflowNode) => {
    if (event.target instanceof Element && event.target.closest('.react-flow__handle')) return;
    const gesture = nodePointerGestureRef.current;
    nodePointerGestureRef.current = null;
    const dragged = suppressNodeClickAfterDragRef.current;
    suppressNodeClickAfterDragRef.current = false;
    if (dragged || (gesture?.nodeId === node.id && (
      gesture.moved || Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 4
    ))) return;
    setSelectedGroupId(null);
    setSelectedNodeId(node.id);
    const preserveSelection = event.shiftKey || event.metaKey || event.ctrlKey;
    setNodes((current) => current.map((item) => {
      const configOpen = item.id === node.id;
      const selected = preserveSelection ? item.selected : item.id === node.id;
      return item.data.configOpen === configOpen && item.selected === selected
        ? item
        : { ...item, selected, data: { ...item.data, configOpen } };
    }));
  }, [setNodes]);

  const visibleCanvasArea = useCallback(() => {
    const rect = canvasSectionRef.current!.getBoundingClientRect();
    const leftOverlay = document.querySelector<HTMLElement>('[data-canvas-overlay="left"]')?.getBoundingClientRect();
    const rightPanel = document.querySelector<HTMLElement>('aside[data-canvas-overlay="right"]')?.getBoundingClientRect();
    const bottomPanel = document.querySelector<HTMLElement>('aside[data-canvas-overlay="bottom"]')?.getBoundingClientRect();
    const left = Math.max(rect.left, leftOverlay?.width ? leftOverlay.right : rect.left);
    const right = Math.min(rect.right, rightPanel?.left ?? rect.right);
    const bottom = bottomPanel && bottomPanel.top - rect.top > 200 ? bottomPanel.top : rect.bottom;
    return { center: flow.screenToFlowPosition({
      x: right > left ? (left + right) / 2 : rect.left + rect.width / 2,
      y: (rect.top + bottom) / 2,
    }), width: Math.max(200, right - left - 48), height: Math.max(200, bottom - rect.top - 200) };
  }, [flow]);

  const centerNewNode = useCallback((node: WorkflowNode, position?: { x: number; y: number }) => {
    const center = position ?? visibleCanvasArea().center;
    const size = getWorkflowBounds([node]);
    node.position = { x: center.x - size.width / 2, y: center.y - size.height / 2 };
    newNodeCentersRef.current.set(node.id, center);
  }, [visibleCanvasArea]);

  const openMaterialFilePicker = useCallback((target: MaterialPickerTarget = {}) => {
    pendingMaterialPickerRef.current = target;
    const targetNode = target.nodeId ? flow.getNode(target.nodeId) : undefined;
    if (materialPickerRef.current) materialPickerRef.current.multiple = !targetNode?.data.media;
    materialPickerRef.current?.click();
  }, [flow]);

  const openEmptyMaterialPicker = useCallback((nodeId: string) => openMaterialFilePicker({ nodeId }), [openMaterialFilePicker]);

  const importMaterialFiles = useCallback((fileList: FileList, target: MaterialPickerTarget = {}) => {
    const selectedFiles = Array.from(fileList);
    if (!selectedFiles.length) return;
    let materials: ReturnType<typeof prepareMaterialFiles>;
    try {
      materials = prepareMaterialFiles(selectedFiles);
    } catch (cause) {
      setMaterialImportFeedback({ message: cause instanceof Error ? cause.message : '无法导入素材。', error: true });
      return;
    }

    const targetNode = target.nodeId ? flow.getNode(target.nodeId) : undefined;
    if (target.nodeId && targetNode?.data.kind !== 'material') return;
    const connection = target.connection && flow.getNode(target.connection.nodeId) ? target.connection : undefined;
    const targetBounds = targetNode ? getWorkflowBounds([targetNode]) : undefined;
    const anchor = targetBounds
      ? { x: targetBounds.x + targetBounds.width + 228, y: targetBounds.y + targetBounds.height / 2 }
      : target.position ?? visibleCanvasArea().center;
    const direction = connection?.handleType === 'target' ? -1 : 1;
    const connectionOffset = connection ? 200 : 0;

    saveHistory();
    setSelectedNodeId(null);
    setContextMenu(null);
    setNodeOptionsOpen(false);
    const usedNames = flow.getNodes().flatMap((node) => [
      node.data.referenceName ?? '',
      ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
      ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName),
    ]).filter(Boolean);

    const batch = materials.map((material, index) => {
      const localUrl = mediaSession.stageLocalMedia(material.file);
      const existing = index === 0 ? targetNode : undefined;
      const data = createMaterialData(material, localUrl, usedNames, existing?.data.referenceName);
      if (existing) return { data, localUrl, node: null };
      const node: WorkflowNode = {
        id: `material-${crypto.randomUUID()}`,
        type: 'material',
        position: { x: 0, y: 0 },
        data: { ...createNodeData('material'), ...data },
      };
      // Keep a horizontal gap between cards even when portrait images expand their height.
      const column = targetNode ? index - 1 : index;
      centerNewNode(node, { x: anchor.x + direction * (connectionOffset + column * 408), y: anchor.y });
      return { data, localUrl, node };
    });

    const createdNodes = batch.flatMap(({ node }) => node ? [node] : []);
    setNodes((current) => [
      ...hideNodeConfig(current).map((node) => node.id === targetNode?.id
        ? { ...node, data: { ...node.data, ...batch[0].data } } : node),
      ...createdNodes,
    ]);
    const firstNode = createdNodes[0];
    if (connection && firstNode) {
      const edge: Connection = connection.handleType === 'source'
        ? { source: connection.nodeId, sourceHandle: connection.handleId, target: firstNode.id, targetHandle: null }
        : { source: firstNode.id, sourceHandle: null, target: connection.nodeId, targetHandle: connection.handleId };
      setEdges((current) => addEdge({ ...edge, type: 'workflow', markerEnd: arrowMarker }, current));
    }

    const updateUploadedMedia = (results: WorkflowMediaAsset[]) => {
      const byLocalUrl = new Map(batch.map(({ localUrl }, index) => [localUrl, results[index]]));
      const updateNodes = (items: WorkflowNode[]) => items.map((node) => {
        const media = node.data.media;
        const result = media && byLocalUrl.get(media.url);
        return result ? { ...node, data: { ...node.data, media: { ...media, ...result } } } : node;
      });
      const updateSnapshots = (items: WorkflowSnapshot[]) => items.map((snapshot) => ({
        ...snapshot, nodes: updateNodes(snapshot.nodes),
      }));
      setNodes(updateNodes);
      setHistory(updateSnapshots);
      setFuture(updateSnapshots);
    };

    const uploadController = new AbortController();
    materialUploadControllersRef.current.add(uploadController);
    void uploadMaterials(materials.map(({ file }) => file), uploadController.signal).then((uploaded) => {
      if (!uploadController.signal.aborted) updateUploadedMedia(uploaded);
    }).catch((cause: unknown) => {
      if (uploadController.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : '素材上传失败。';
      updateUploadedMedia(batch.map(({ data }) => ({ ...data.media, uploadStatus: 'failed', uploadError: message })));
    }).finally(() => {
      materialUploadControllersRef.current.delete(uploadController);
    });

    const skipped = selectedFiles.length - materials.length;
    setMaterialImportFeedback(skipped ? { message: `已导入 ${materials.length} 个素材，跳过 ${skipped} 个不支持的文件。`, error: false } : null);
  }, [centerNewNode, flow, mediaSession, saveHistory, setEdges, setNodes, visibleCanvasArea]);

  const handleMaterialPickerChange = useCallback((event: ReactChangeEvent<HTMLInputElement>) => {
    const target = pendingMaterialPickerRef.current;
    pendingMaterialPickerRef.current = null;
    if (event.currentTarget.files?.length) importMaterialFiles(event.currentTarget.files, target ?? undefined);
    event.currentTarget.value = '';
  }, [importMaterialFiles]);

  const addCanvasAssetCopy = useCallback((draggedNode: WorkflowNode, position: { x: number; y: number }) => {
    const currentNodes = flow.getNodes();
    const currentNode = currentNodes.find((node) => node.id === draggedNode.id);
    const sourceNode = currentNode ?? {
      ...draggedNode,
      id: currentNodes.some((node) => node.id === draggedNode.id)
        ? `asset-source-${crypto.randomUUID()}`
        : draggedNode.id,
    };
    const sourceNodes = currentNode ? currentNodes : [...currentNodes, sourceNode];
    const copies = duplicateWorkflowSelection(sourceNodes, [], [sourceNode.id], position);
    const copiedNode = copies.nodes[0];
    if (!copiedNode) return;

    saveHistory();
    setSelectedGroupId(null);
    setSelectedNodeId(copiedNode.data.kind === 'material' ? null : copiedNode.id);
    setNodes((current) => [
      ...hideNodeConfig(current).map((node) => node.selected ? { ...node, selected: false } : node),
      ...copies.nodes,
    ]);
  }, [flow, saveHistory, setNodes]);

  const createCanvasAssetAtCenter = useCallback((node: WorkflowNode) => {
    addCanvasAssetCopy(node, visibleCanvasArea().center);
  }, [addCanvasAssetCopy, visibleCanvasArea]);

  const deleteCanvasAsset = useCallback((node: WorkflowNode) => {
    const currentNode = flow.getNode(node.id);
    if (!currentNode || currentNode.deletable === false) return;
    saveHistory();
    newNodeCentersRef.current.delete(node.id);
    setSelectedNodeId((current) => current === node.id ? null : current);
    setNodes((current) => current.filter((item) => item.id !== node.id));
    setEdges((current) => current.filter(({ source, target }) => source !== node.id && target !== node.id));
  }, [flow, saveHistory, setEdges, setNodes]);

  const handleFileDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    const isFileDrop = event.dataTransfer.types.includes('Files');
    const isAssetDrop = event.dataTransfer.types.includes(canvasAssetDragType);
    if (!isFileDrop && !isAssetDrop) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleFileDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    const isFileDrop = event.dataTransfer.types.includes('Files');
    const isAssetDrop = event.dataTransfer.types.includes(canvasAssetDragType);
    if (!isFileDrop && !isAssetDrop) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.target instanceof Element && event.target.closest('[data-canvas-overlay], [data-canvas-controls], .react-flow__panel')) return;
    if (isAssetDrop) {
      const draggedNode = readCanvasAssetDrag(event.dataTransfer);
      if (!draggedNode || !isCanvasAssetDraggable(draggedNode)) return;
      addCanvasAssetCopy(draggedNode, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
      return;
    }
    importMaterialFiles(event.dataTransfer.files, { position: flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }) });
  }, [addCanvasAssetCopy, flow, importMaterialFiles]);

  const locateHistoryResult = useCallback((entry: GenerationHistoryEntry, index: number) => {
    const node = findHistoryNode(entry, flow.getNodes());
    if (!node) return;
    const media = historyMedia(entry.node)[index];
    setSelectedNodeId(null);
    setNodes((current) => hideNodeConfig(current).map((item) => ({ ...item, selected: item.id === node.id,
      ...(item.id === node.id && media ? { data: { ...item.data, configOpen: false, media } } : {}),
    })));
    const area = visibleCanvasArea();
    const bounds = getWorkflowBounds([node]);
    const view = flow.getViewport();
    const zoom = Math.min(view.zoom, area.width / bounds.width, area.height / bounds.height);
    const screenCenter = { x: view.x + area.center.x * view.zoom, y: view.y + area.center.y * view.zoom };
    void flow.setViewport({ zoom, x: screenCenter.x - (bounds.x + bounds.width / 2) * zoom,
      y: screenCenter.y - (bounds.y + bounds.height / 2) * zoom }, { duration: 260 });
  }, [flow, setNodes, visibleCanvasArea]);

  const locateCanvasAsset = useCallback((node: WorkflowNode) => {
    const currentNode = flow.getNode(node.id);
    if (!currentNode) return;
    setSelectedGroupId(null);
    setSelectedNodeId(currentNode.data.kind === 'material' ? null : currentNode.id);
    setContextMenu(null);
    setNodes((current) => hideNodeConfig(current).map((item) => ({ ...item, selected: item.id === currentNode.id })));
    const area = visibleCanvasArea();
    const bounds = getWorkflowBounds([currentNode]);
    const view = flow.getViewport();
    const zoom = Math.min(view.zoom, area.width / Math.max(1, bounds.width), area.height / Math.max(1, bounds.height));
    const screenCenter = { x: view.x + area.center.x * view.zoom, y: view.y + area.center.y * view.zoom };
    void flow.setViewport({ zoom, x: screenCenter.x - (bounds.x + bounds.width / 2) * zoom,
      y: screenCenter.y - (bounds.y + bounds.height / 2) * zoom }, { duration: 260 });
  }, [flow, setNodes, visibleCanvasArea]);

  const restoreHistoryResult = useCallback((entry: GenerationHistoryEntry, index: number) => {
    if (findHistoryNode(entry, flow.getNodes())) { locateHistoryResult(entry, index); return; }
    saveHistory();
    const node = restoreHistoryNode(entry, flow.getNodes(), index);
    centerNewNode(node);
    setSelectedNodeId(null);
    setContextMenu(null);
    setNodes((current) => [...hideNodeConfig(current).map((item) => item.selected ? { ...item, selected: false } : item), node]);
  }, [flow, locateHistoryResult, saveHistory, centerNewNode, setNodes]);

  const addNode = useCallback((kind: WorkflowNodeKind, position?: { x: number; y: number }, pendingConnection?: CanvasContextMenu['pendingConnection'], centerAtPosition = false) => {
    if (pendingConnection && !flow.getNode(pendingConnection.nodeId)) return;
    saveHistory();
    const data = createNodeData(kind);
    if (kind === 'prompt') data.title = getNextTextNodeTitle(flow.getNodes());
    const node: WorkflowNode = {
      id: `${kind}-${crypto.randomUUID()}`,
      type: kind,
      position: position ?? { x: 0, y: 0 },
      data,
    };
    if (!position || centerAtPosition) centerNewNode(node, position);
    const selectNewNode = !position || Boolean(pendingConnection) || centerAtPosition;
    if (selectNewNode) {
      node.selected = true;
      setSelectedNodeId(null);
    }
    if (pendingConnection && position) {
      const size = getWorkflowBounds([node]);
      node.position = {
        x: pendingConnection.handleType === 'source' ? position.x + 20 : position.x - size.width - 20,
        y: position.y - (size.height + 32) / 2,
      };
      const connection: Connection = pendingConnection.handleType === 'source'
        ? { source: pendingConnection.nodeId, sourceHandle: pendingConnection.handleId, target: node.id, targetHandle: null }
        : { source: node.id, sourceHandle: null, target: pendingConnection.nodeId, targetHandle: pendingConnection.handleId };
      // One history entry covers both creation and its edge, including reverse drags from an input.
      setEdges((current) => addEdge({ ...connection, type: 'workflow', markerEnd: arrowMarker }, current));
    }
    setNodes((current) => [...(selectNewNode
      ? hideNodeConfig(current).map((item) => item.selected ? { ...item, selected: false } : item) : current), node]);
  }, [flow, saveHistory, centerNewNode, setEdges, setNodes]);

  const openContextMenu = useCallback((event: ReactMouseEvent | MouseEvent, selection?: WorkflowNode[], groupId?: string) => {
    event.preventDefault();
    event.stopPropagation();
    const flowPosition = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    rippleRef.current?.emit({ position: flowPosition });
    const selectedNodes = selection ?? flow.getNodes().filter((node) => node.selected);
    const bounds = getWorkflowBounds(selectedNodes);
    const insideSelection = selectedNodes.length > 0 && (Boolean(selection)
      || (flowPosition.x >= bounds.x && flowPosition.x <= bounds.x + bounds.width
        && flowPosition.y >= bounds.y && flowPosition.y <= bounds.y + bounds.height));
    const groupAtPointer = [...groups].reverse().find(({ bounds: rect }) => flowPosition.x >= rect.x
      && flowPosition.x <= rect.x + rect.width && flowPosition.y >= rect.y && flowPosition.y <= rect.y + rect.height);
    const targetGroupId = groupId ?? (selection ? undefined : groupAtPointer?.id);
    if (targetGroupId) {
      setSelectedGroupId(targetGroupId);
      setSelectedNodeId(null);
      setNodes(hideAndClearNodeSelection);
    }
    setNodeOptionsOpen(false);
    setContextMenu({
      left: event.clientX,
      top: event.clientY,
      flowPosition,
      selectionNodeIds: insideSelection && !targetGroupId ? selectedNodes.map((node) => node.id) : undefined,
      groupId: targetGroupId,
    });
  }, [flow, groups]);

  const handleCanvasDoubleClick = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    if (event.target.closest('[data-workflow-group]')) return;
    if (!event.target.closest('.react-flow__pane, .react-flow__node, .react-flow__edge')
      || event.target.closest('.react-flow__panel, .react-flow__node-toolbar')) return;
    const flowPosition = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
    rippleRef.current?.emit({ position: flowPosition });
    // Node text editing and edge gestures keep their existing double-click behavior.
    if (event.target.closest('.react-flow__node, .react-flow__edge')) return;
    event.preventDefault();
    event.stopPropagation();
    setNodeOptionsOpen(false);
    setContextMenu({ left: event.clientX, top: event.clientY, flowPosition, nodeList: true });
  }, [flow]);

  const handlePaneContextMenu = useCallback((event: ReactMouseEvent | MouseEvent) => {
    openContextMenu(event);
  }, [openContextMenu]);

  const handleNodeContextMenu = useCallback((event: ReactMouseEvent, node: WorkflowNode) => {
    openContextMenu(event, undefined, node.data.group?.id);
  }, [openContextMenu]);

  const handleEdgeContextMenu = useCallback((event: ReactMouseEvent, _edge: WorkflowEdge) => {
    openContextMenu(event);
  }, [openContextMenu]);

  const handleSelectionContextMenu = useCallback((event: ReactMouseEvent, selection: WorkflowNode[]) => {
    const firstGroupId = selection[0]?.data.group?.id;
    const groupId = firstGroupId && selection.every((node) => node.data.group?.id === firstGroupId) ? firstGroupId : undefined;
    openContextMenu(event, selection, groupId);
  }, [openContextMenu]);

  const handleGroupContextMenu = useCallback((groupId: string, event: GroupContextMenuPoint) => {
    event.preventDefault();
    event.stopPropagation();
    setSelectedGroupId(groupId);
    setSelectedNodeId(null);
    setNodes(hideAndClearNodeSelection);
    setNodeOptionsOpen(false);
    setContextMenu({
      left: event.clientX,
      top: event.clientY,
      flowPosition: flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }),
      groupId,
    });
  }, [flow]);

  const handleContextMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = (event.target as Element).closest('[role="menu"]');
    if (menu === nodeOptionsMenuRef.current && ['ArrowLeft', 'Escape'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      setNodeOptionsOpen(false);
      nodeOptionsTriggerRef.current?.focus({ preventScroll: true });
      return;
    }
    if (event.target === nodeOptionsTriggerRef.current && event.key === 'ArrowRight') {
      event.preventDefault();
      openNodeOptions(true);
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[nextIndex]?.focus();
  };

  const addNodeFromMenu = (kind: WorkflowNodeKind) => {
    if (!contextMenu) return;
    if (kind === 'material') {
      openMaterialFilePicker({ position: contextMenu.flowPosition, connection: contextMenu.pendingConnection });
    } else {
      addNode(kind, contextMenu.flowPosition, contextMenu.pendingConnection, contextMenu.nodeList);
    }
    setContextMenu(null);
    setNodeOptionsOpen(false);
  };

  const undo = () => {
    const previous = history.at(-1);
    if (!previous) return;
    captureGenerationHistory(flow.getNodes());
    setFuture((items) => [{ nodes: hideNodeConfig(nodes), edges }, ...items]);
    setHistory((items) => items.slice(0, -1));
    setNodes(hideNodeConfig(previous.nodes));
    setEdges(previous.edges);
  };

  const redo = () => {
    const next = future[0];
    if (!next) return;
    captureGenerationHistory(flow.getNodes());
    setHistory((items) => [...items, { nodes: hideNodeConfig(nodes), edges }]);
    setFuture((items) => items.slice(1));
    setNodes(hideNodeConfig(next.nodes));
    setEdges(next.edges);
  };

  const duplicateSelection = () => {
    if (!contextMenu?.selectionNodeIds?.length) return;
    const copies = duplicateWorkflowSelection(nodes, edges, contextMenu.selectionNodeIds);
    if (!copies.nodes.length) return;
    saveHistory();
    setSelectedNodeId(null);
    setNodes((current) => [
      ...hideNodeConfig(current).map((node) => node.selected ? { ...node, selected: false } : node),
      ...copies.nodes,
    ]);
    setEdges((current) => [...current.map((edge) => edge.selected ? { ...edge, selected: false } : edge), ...copies.edges]);
    setContextMenu(null);
    setNodeOptionsOpen(false);
    requestAnimationFrame(() => { void flow.fitView({ nodes: copies.nodes, padding: 0.22, duration: 360 }); });
  };

  const arrangeNodes = useCallback((nodeIds?: string[]) => {
    if (!nodes.length || (nodeIds && !nodeIds.length)) return;
    saveHistory();
    setNodes((current) => arrangeWorkflowNodes(current, edges, nodeIds));
    if (!nodeIds) requestAnimationFrame(() => { void flow.fitView({ padding: 0.22, duration: 360 }); });
  }, [edges, flow, nodes, saveHistory, setNodes]);

  const selectGroup = useCallback((groupId: string) => {
    setSelectedGroupId(groupId);
    setSelectedNodeId(null);
    setNodes(hideAndClearNodeSelection);
  }, [setNodes]);

  const createGroupFromSelection = (nodeIds?: string[]) => {
    const selectionNodeIds = nodeIds ?? contextMenu?.selectionNodeIds ?? flow.getNodes().filter((node) => node.selected).map((node) => node.id);
    if (selectionNodeIds.length < 2) return;
    const result = createWorkflowGroup(flow.getNodes(), selectionNodeIds);
    if (!result) return;
    saveHistory();
    setSelectedNodeId(null);
    setNodes(hideNodeConfig(result.nodes).map((node) => node.selected ? { ...node, selected: false } : node));
    setSelectedGroupId(result.group.id);
    setContextMenu(null);
    setNodeOptionsOpen(false);
  };

  const renameGroup = useCallback((groupId: string, name: string) => {
    const currentGroup = getWorkflowGroups(flow.getNodes()).find((group) => group.id === groupId);
    if (!name.trim() || currentGroup?.name === name.trim()) {
      setEditingGroupId(null);
      return;
    }
    saveHistory();
    setNodes((current) => renameWorkflowGroup(current, groupId, name));
    setEditingGroupId(null);
  }, [flow, saveHistory, setNodes]);

  const resizeGroup = useCallback((groupId: string, bounds: WorkflowGroupBounds) => {
    saveHistory();
    setNodes((current) => resizeWorkflowGroup(current, groupId, bounds));
  }, [saveHistory, setNodes]);

  const startMovingGroup = useCallback(() => {
    saveHistory();
  }, [saveHistory]);

  const moveGroup = useCallback((groupId: string, delta: { x: number; y: number }) => {
    setNodes((current) => moveWorkflowGroup(current, groupId, delta));
  }, [setNodes]);

  const ungroup = (groupId: string) => {
    saveHistory();
    setNodes((current) => ungroupWorkflow(current, groupId));
    setSelectedGroupId(null);
    setEditingGroupId(null);
    setContextMenu(null);
    setNodeOptionsOpen(false);
  };

  const handleNodeDragStop = useCallback((_event: MouseEvent | TouchEvent, _node: WorkflowNode, dragged: WorkflowNode[]) => {
    setNodes((current) => dragged.reduce((items, node) => syncWorkflowGroupMembership(items, node.id), current));
  }, [setNodes]);

  const centerCanvas = useCallback(() => {
    void flow.fitView({ padding: 0.22, duration: 360 });
  }, [flow]);

  const activeGroupIdForShortcut = useCallback(() => {
    if (selectedGroupId) return selectedGroupId;
    const selectedGroupIds = new Set(flow.getNodes().filter((node) => node.selected)
      .map((node) => node.data.group?.id).filter((id): id is string => Boolean(id)));
    return selectedGroupIds.size === 1 ? [...selectedGroupIds][0] : undefined;
  }, [flow, selectedGroupId]);

  const setZoomAtCanvasCenter = useCallback((zoom: number) => {
    const rect = canvasSectionRef.current?.getBoundingClientRect();
    if (!rect) return;
    const current = flow.getViewport();
    const center = { x: rect.width / 2, y: rect.height / 2 };
    const worldCenter = {
      x: (center.x - current.x) / current.zoom,
      y: (center.y - current.y) / current.zoom,
    };
    void flow.setViewport({ x: center.x - worldCenter.x * zoom, y: center.y - worldCenter.y * zoom, zoom }, { duration: 260 });
  }, [flow]);

  const fitSelectedNodes = useCallback(() => {
    const currentNodes = flow.getNodes();
    const selectedNodes = currentNodes.filter((node) => node.selected);
    const targetNodes = selectedNodes.length ? selectedNodes
      : selectedGroupId ? currentNodes.filter((node) => node.data.group?.id === selectedGroupId)
        : selectedNodeId ? currentNodes.filter((node) => node.id === selectedNodeId) : [];
    if (!targetNodes.length) return;
    void flow.fitView({ nodes: targetNodes, padding: 0.22, duration: 360 });
  }, [flow, selectedGroupId, selectedNodeId]);

  const openSelectedImagePreview = useCallback(() => {
    const currentNodes = flow.getNodes();
    const selectedNodes = currentNodes.filter((node) => node.selected);
    const node = selectedNodes.length === 1 ? selectedNodes[0]
      : selectedNodeId ? currentNodes.find((item) => item.id === selectedNodeId) : undefined;
    if (!node) return false;
    const button = canvasSectionRef.current?.querySelector<HTMLElement>(`[data-canvas-preview-button="${CSS.escape(node.id)}"]`);
    if (!button) return false;
    button.click();
    return true;
  }, [flow, selectedNodeId]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.code === 'Slash' && !event.shiftKey) {
        event.preventDefault();
        setAgentOpen((open) => !open);
        return;
      }
      if (isEditableShortcutTarget(event.target)) return;

      if (modifier && event.code === 'KeyZ') {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (modifier && event.code === 'KeyY') {
        event.preventDefault();
        redo();
        return;
      }
      if (modifier && event.code === 'KeyG') {
        event.preventDefault();
        if (event.shiftKey) {
          const groupId = activeGroupIdForShortcut();
          if (groupId) ungroup(groupId);
        } else {
          createGroupFromSelection();
        }
        return;
      }
      if (modifier && event.code === 'Equal') {
        event.preventDefault();
        void flow.zoomIn({ duration: 260 });
        return;
      }
      if (modifier && event.code === 'Minus') {
        event.preventDefault();
        void flow.zoomOut({ duration: 260 });
        return;
      }
      if (modifier && event.code === 'Digit1') {
        event.preventDefault();
        setZoomAtCanvasCenter(1);
        return;
      }
      if (!modifier && event.shiftKey && event.code === 'Digit1') {
        event.preventDefault();
        centerCanvas();
        return;
      }
      if (!modifier && event.shiftKey && event.code === 'Digit2') {
        event.preventDefault();
        fitSelectedNodes();
        return;
      }
      if (!modifier && !event.altKey && event.code === 'KeyF' && openSelectedImagePreview()) {
        event.preventDefault();
      }
    };

    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [activeGroupIdForShortcut, centerCanvas, createGroupFromSelection, fitSelectedNodes, flow, openSelectedImagePreview, redo, setZoomAtCanvasCenter, undo, ungroup]);

  const focusAgentNodes = useCallback((items: WorkflowNode[]) => {
    if (!items.length) return;
    const bounds = getWorkflowBounds(items);
    const left = 140;
    const panel = document.querySelector<HTMLElement>('aside[data-canvas-overlay="right"]')?.getBoundingClientRect();
    const bottomPanel = document.querySelector<HTMLElement>('aside[data-canvas-overlay="bottom"]')?.getBoundingClientRect();
    const right = panel ? window.innerWidth - panel.left + 20 : 80;
    const width = Math.max(200, window.innerWidth - left - right);
    const height = bottomPanel ? Math.max(60, bottomPanel.top - 110) : Math.max(240, window.innerHeight - 200);
    const zoom = Math.min(1, width / (bounds.width + 100), height / (bounds.height + 80));
    void flow.setViewport({ x: left + (width - bounds.width * zoom) / 2 - bounds.x * zoom,
      y: 90 + (height - bounds.height * zoom) / 2 - bounds.y * zoom, zoom }, { duration: 350 });
  }, [flow]);
  const agent = useAgentController({ sessionId: activeAgentSessionId, flow, messages, setMessages, prompt, setPrompt, images: agentImages,
    generation: agentGeneration.selection, generationReady: agentGeneration.ready, chatModel: chatModel?.id,
    marketingVideoSettings: { kind: 'video', ...agentGeneration.settings.video },
    onMarketingVideoSelected: () => agentGeneration.setSettings((current) => ({ ...current, kind: 'video' })),
    attachments: agentMaterials.attachments, isUploading: agentMaterials.isUploading, clearAttachments: agentMaterials.clear,
    saveHistory, onBeforeBuild: () => { setSelectedNodeId(null); setContextMenu(null); }, flush: autosave.flush, focusNodes: focusAgentNodes });
  const sendAgentMessage = useCallback(() => {
    if (agent.isLoading || agentMaterials.isUploading || agentMaterials.attachments.some((attachment) => attachment.uploadStatus)
      || (!prompt.trim() && !agentMaterials.attachments.length)) return;
    if (agentSessionDraft?.id === activeAgentSessionId) {
      setAgentSessions((current) => current.some((session) => session.id === agentSessionDraft.id)
        ? current
        : [...current, agentSessionDraft]);
      setAgentSessionDraft(null);
    }
    void agent.send();
  }, [activeAgentSessionId, agent, agentMaterials.attachments, agentMaterials.isUploading, agentSessionDraft, prompt]);
  useEffect(() => {
    const firstTask = getFirstAgentWorkflowTask(messages);
    const sessionTitle = firstTask?.plan.title.trim();
    if (!sessionTitle) return;
    setAgentSessions((current) => current.map((session) => session.id === activeAgentSessionId && session.title !== sessionTitle
      ? { ...session, title: sessionTitle }
      : session));
  }, [activeAgentSessionId, messages]);
  const focusAgentNodeIds = (ids: string[]) => {
    const targets = flow.getNodes().filter((node) => ids.includes(node.id));
    if (!targets.length) return;
    const targetIds = new Set(targets.map(({ id }) => id));
    const targetId = targets.at(-1)!.id;
    setSelectedGroupId(null);
    setSelectedNodeId(targetId);
    setNodes((current) => current.map((node) => {
      const selected = targetIds.has(node.id);
      const configOpen = selected;
      return node.selected === selected && node.data.configOpen === configOpen
        ? node : { ...node, selected, data: { ...node.data, configOpen } };
    }));
    const expandedTargets = targets.map((node) => ({ ...node, selected: true, data: { ...node.data, configOpen: true } }));
    const bottomPanel = document.querySelector<HTMLElement>('aside[data-canvas-overlay="bottom"]')?.getBoundingClientRect();
    if (window.innerWidth <= 760 || (bottomPanel && bottomPanel.top < 240)) {
      setAgentOpen(false);
      requestAnimationFrame(() => { void flow.fitView({ nodes: expandedTargets, padding: 0.25, duration: 350 }); });
    } else focusAgentNodes(expandedTargets);
  };
  const saveActiveAgentSession = useCallback(() => {
    const updateSession = (session: AgentSession) => ({ ...session, messages, agentPrompt: prompt,
      title: getFirstAgentWorkflowTask(messages)?.plan.title.trim() || (session.title === '默认会话' ? '新会话' : session.title),
      agentAttachments: savedAgentAttachments, agentImageAliases, agentGenerationSettings: agentGeneration.settings });
    setAgentSessions((current) => {
      const existing = current.some((session) => session.id === activeAgentSessionId);
      if (existing) return current.map((session) => session.id === activeAgentSessionId ? updateSession(session) : session);
      return current;
    });
  }, [activeAgentSessionId, agentGeneration.settings, agentImageAliases, savedAgentAttachments, messages, prompt]);
  const openAgentSession = (next: AgentSession, draft = false) => {
    setComposerReferences(null);
    setActiveAgentSessionId(next.id);
    setMessages(next.messages);
    setPrompt(next.agentPrompt);
    setAgentSessionDraft(draft ? next : null);
    agentMaterials.replace(next.agentAttachments ?? []);
    setAgentImageAliases(next.agentImageAliases ?? {});
    if (next.agentGenerationSettings) agentGeneration.setSettings(next.agentGenerationSettings);
  };
  const selectAgentSession = (sessionId: string) => {
    if (agent.isLoading || sessionId === activeAgentSessionId) return;
    const next = agentSessions.find((session) => session.id === sessionId);
    if (!next) return;
    if (agentSessionDraft?.id !== activeAgentSessionId) saveActiveAgentSession();
    openAgentSession(next);
  };
  const newAgentSession = () => {
    if (agent.isLoading || agentSessions.length >= 20 || (agentSessionDraft && (prompt.trim() || agentMaterials.attachments.length))) return;
    if (agentSessionDraft?.id !== activeAgentSessionId) saveActiveAgentSession();
    openAgentSession(createAgentSession(), true);
  };
  const deleteAgentSession = (sessionId: string) => {
    const index = agentSessions.findIndex((session) => session.id === sessionId);
    if (index < 0) return;
    agent.stop(sessionId);
    setAgentSessions((current) => current.filter((session) => session.id !== sessionId));
    if (sessionId === activeAgentSessionId) {
      const next = agentSessions[index + 1] ?? agentSessions[index - 1];
      if (next) openAgentSession(next);
      else openAgentSession(createAgentSession(), true);
    }
  };

  const miniMapColor = useCallback((node: WorkflowNode) => node.data.accent, []);
  const nodeCountLabel = useMemo(() => `节点 ${nodes.length}`, [nodes.length]);
  const edgeCountLabel = useMemo(() => `${edges.length} EDGES`, [edges.length]);
  const saveStatusLabel = autosave.status === 'saving' ? '保存中…'
    : autosave.status === 'error' ? '保存失败'
      : autosave.status === 'deleted' ? '画布已删除' : '已保存';
  const hideObscuredCanvasControls = !agentOpen ? '' : agentDockedBottom
    ? assetManagerOpen ? 'max-[2340px]:hidden' : 'max-[1700px]:hidden'
    : 'max-[760px]:hidden';

  return (
    <main data-canvas-border-unified className={`${agentPanelStyles.canvasLayout} relative h-screen w-screen overflow-hidden bg-canvas text-ink [--color-canvas-border:#272728] [--color-line:#272728] [--color-line-strong:#272728] [--canvas-edge-gap:18px] [--canvas-assets-width:640px] max-[760px]:[--canvas-edge-gap:8px] max-[760px]:[--canvas-assets-width:calc(100vw-84px)] ${assetManagerOpen ? sideAgentOpen ? assetManagerStyles.panelAndAgentOpen : assetManagerStyles.panelOpen : ''}`}>
      <CanvasAssetManager key={initialCanvas.id} nodes={nodes} edges={edges} currentCanvasId={initialCanvas.id} open={assetManagerOpen}
        onLocate={locateCanvasAsset} onCreate={createCanvasAssetAtCenter} onRename={renameNode} onDelete={deleteCanvasAsset}
        canAddToConversation={(node) => Boolean(getCanvasAssetReference(node))} onAddToConversation={addCanvasAssetToConversation}
        onClose={() => setAssetManagerOpen(false)} triggerRef={assetManagerTriggerRef} />
      <ToolRail onAddNode={addNode} onUploadMaterial={() => openMaterialFilePicker()} assetManagerOpen={assetManagerOpen} hideOnNarrow={nodes.some((node) => ['motion', 'image', 'video'].includes(node.data.kind) && node.data.configOpen)} />
      <button data-canvas-navigation type="button" onClick={returnToWorkbench} disabled={leaving} aria-label="返回工作台" title="返回工作台" className="absolute left-[26px] top-[calc(var(--canvas-edge-gap)-3px)] z-20 grid size-9 place-items-center rounded-[10px] border border-line-strong bg-[#181818] text-ink transition-colors hover:bg-[#202020] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ink disabled:opacity-50 max-[760px]:left-[14px] max-[760px]:top-[5px]">
        {leaving ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <ArrowLeft size={14} aria-hidden="true" />}
      </button>
      <div data-canvas-overlay="top"
        className={`pointer-events-none absolute top-[calc(var(--canvas-edge-gap)-10px)] left-[90px] z-[35] flex h-[var(--canvas-header-height)] items-center justify-between pl-5 transition-[right] duration-220 ease-out motion-reduce:transition-none max-[760px]:top-0 max-[760px]:left-[72px] max-[760px]:pl-2 ${sideAgentOpen ? 'right-[calc(var(--canvas-agent-width)_+_var(--canvas-edge-gap)_+_16px)] max-[600px]:invisible max-[600px]:right-[var(--canvas-edge-gap)]' : 'right-[var(--canvas-edge-gap)]'}`}>
        <div ref={canvasMenuRef} onKeyDown={(event) => {
          if (event.key !== 'Escape' || !canvasMenuOpen) return;
          event.stopPropagation();
          setCanvasMenuOpen(false);
          canvasMenuTriggerRef.current?.focus();
        }} className="relative flex min-w-0 flex-1 -translate-y-1 items-center gap-2 pr-3">
          <div className="pointer-events-auto inline-flex h-9 w-fit max-w-full items-center rounded-[10px] bg-[#181818] transition-colors hover:bg-[#202020] focus-within:bg-[#202020]">
            <input ref={canvasTitleInputRef} aria-label="画布名称" value={title} maxLength={80} disabled={canvasSwitching}
              onChange={(event) => setTitle(event.target.value)}
              onBlur={() => setTitle((value) => value.trim() || defaultCanvasTitle)}
              onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
              style={{ width: canvasTitleInputWidth }}
              className="h-full min-w-0 max-w-full overflow-hidden bg-transparent p-2 text-ellipsis text-xs font-normal leading-4 text-ink outline-none selection:bg-[#52759f]/75 selection:text-white disabled:opacity-60" />
            <button ref={canvasMenuTriggerRef} type="button" disabled={canvasSwitching} aria-expanded={canvasMenuOpen} aria-controls="canvas-selector-popover" aria-label="切换画布或新建画布"
              onClick={() => setCanvasMenuOpen((open) => !open)} className="grid h-full w-8 shrink-0 place-items-center rounded-r-[10px] text-secondary transition-colors hover:bg-[#202020] hover:text-ink focus-visible:outline-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60">
              {canvasSwitching ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
                : <ChevronDown size={14} className={`transition-transform ${canvasMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />}
            </button>
          </div>
          {canvasMenuOpen ? (
            <div id="canvas-selector-popover" role="region" aria-label="画布列表" className="pointer-events-auto absolute left-0 top-[calc(100%+8px)] z-50 w-[320px] max-w-[calc(100vw-96px)] overflow-hidden rounded-[14px] border border-white/[.12] bg-[#242424] p-2 shadow-[0_18px_50px_rgba(0,0,0,.55)]">
              <p className="px-2 pb-2 pt-1 text-xs font-normal text-muted">画布</p>
              <div className="canvas-hover-scrollbar grid max-h-[min(52vh,360px)] gap-1 overflow-y-auto pr-0.5">
                {canvasListStatus === 'loading' ? <p role="status" className="px-3 py-3 text-xs text-secondary">正在加载画布…</p> : null}
                {canvasListStatus === 'error' ? (
                  <button type="button" onClick={() => setCanvasListAttempt((attempt) => attempt + 1)} className="w-full rounded-[10px] px-3 py-3 text-left text-xs text-secondary transition-colors hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-white">加载失败，点击重试</button>
                ) : null}
                {canvasListStatus === 'ready' && canvasSummaries.length === 0 ? <p className="px-3 py-3 text-xs text-secondary">暂无画布</p> : null}
                {canvasListStatus === 'ready' ? canvasSummaries.map((canvas) => <button key={canvas.id} type="button" disabled={canvasSwitching}
                  onClick={() => void switchCanvas(canvas.id)} className={`flex min-h-10 items-center gap-3 rounded-[10px] px-3 text-left transition-colors hover:bg-[#181818] focus-visible:outline-2 focus-visible:outline-white ${canvas.id === initialCanvas.id ? 'bg-[#181818]' : ''}`}>
                  <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-[8px] bg-white/[.08] text-secondary">
                    {canvas.previewMedia ? <CanvasPreview preview={canvas.preview} previewMedia={canvas.previewMedia} />
                      : <Iconfont name="icon-huabu" size={16} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-xs font-normal text-ink">{canvas.title || defaultCanvasTitle}</span>
                  {canvas.id === initialCanvas.id ? <Check size={16} className="shrink-0 text-ink" aria-label="当前画布" /> : null}
                </button>) : null}
              </div>
              <div className="mt-2 border-t border-white/[.1] pt-2">
                <button type="button" disabled={canvasSwitching} onClick={() => void createNewCanvas()}
                  className="flex min-h-10 w-full items-center gap-3 rounded-[10px] px-3 text-left text-xs font-normal text-ink transition-colors hover:bg-[#181818] focus-visible:outline-2 focus-visible:outline-white">
                  <span className="grid size-7 shrink-0 place-items-center rounded-[8px] bg-white/[.08] text-secondary"><Plus size={15} aria-hidden="true" /></span>
                  <span>新建画布</span>
                </button>
              </div>
            </div>
          ) : null}
          <button ref={assetManagerTriggerRef} type="button" data-canvas-asset-manager-trigger
            aria-expanded={assetManagerOpen} aria-controls={assetManagerOpen ? 'canvas-asset-manager-panel' : undefined}
            aria-label={assetManagerOpen ? '收起资产管理' : '打开资产管理'}
            title={assetManagerOpen ? '收起资产管理' : '资产管理'}
            onClick={() => setAssetManagerOpen((value) => !value)}
            className={`pointer-events-auto flex shrink-0 items-center justify-center rounded-[10px] bg-[#181818] text-white transition-colors hover:bg-[#202020] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${assetManagerOpen ? 'size-9' : 'h-9 gap-2 px-2.5 text-xs font-normal'}`}>
            <Iconfont name="icon-guanlizhongxin-shezhi-04" size={14} />
            {!assetManagerOpen ? <span>资产管理</span> : null}
          </button>
          <div ref={canvasMetaRef} className="pointer-events-none flex shrink-0 items-center gap-3 whitespace-nowrap text-[0.625rem] font-normal text-[#a2a2a2] max-[760px]:hidden" aria-live="polite">
            <span>{nodeCountLabel}</span>
            <span className="h-3 w-px bg-white/[.14]" aria-hidden="true" />
            <span>{saveStatusLabel}</span>
          </div>
        </div>
        <div ref={canvasHeaderActionsRef} className="pointer-events-auto absolute right-0 top-0 flex h-full -translate-y-1 items-center gap-2 max-[760px]:gap-1">
          <GenerationHistory entries={generationHistory} nodes={nodes} onLocate={locateHistoryResult} onRestore={restoreHistoryResult} />
          <button className="grid h-8 w-8 place-items-center rounded-[9px] border border-line bg-[#181818] text-ink transition-colors hover:border-line-strong hover:bg-[#202020] disabled:opacity-35 max-[760px]:h-8 max-[760px]:w-8" onClick={undo} disabled={!history.length} aria-label="撤销" title="撤销"><Undo2 size={12} /></button>
          <button className="grid h-8 w-8 place-items-center rounded-[9px] border border-line bg-[#181818] text-ink transition-colors hover:border-line-strong hover:bg-[#202020] disabled:opacity-35 max-[760px]:h-8 max-[760px]:w-8" onClick={redo} disabled={!future.length} aria-label="重做" title="重做"><Redo2 size={12} /></button>
          <AccountControls account={account} onSignOut={() => void signOut()} />
        </div>
      </div>
      {autosave.error || navigationError ? (
        <div role="alert" className="absolute left-32 top-24 z-30 max-w-[calc(100vw-160px)] rounded-xl border border-line-strong bg-panel px-4 py-3 text-sm text-ink max-[760px]:left-24 max-[760px]:max-w-[calc(100vw-112px)]">
          <p>{autosave.error || (navigationError === 'signOut' ? '退出登录失败，请重试。' : navigationError === 'canvas' ? '切换画布失败，请重试。' : '返回工作台失败，请重试。')}</p>
          <button type="button" className="mt-2 underline underline-offset-4" onClick={() => {
            if (navigationError === 'signOut') void signOut();
            else if (navigationError === 'canvas') setCanvasMenuOpen(true);
            else if (navigationError === 'return' || autosave.status === 'deleted') void returnToWorkbench();
            else void autosave.flush();
          }}>
            {navigationError === 'signOut' ? '重试退出登录' : navigationError === 'canvas' ? '重试打开画布列表' : autosave.status === 'deleted' ? '返回工作台' : navigationError ? '重试返回' : '重试保存'}
          </button>
        </div>
      ) : null}
      <section
        ref={canvasSectionRef}
        className="absolute inset-0 z-0"
        aria-label="无限画布"
        onDragOverCapture={handleFileDragOver}
        onDropCapture={handleFileDrop}
        onPointerDownCapture={handleCanvasPointerDownCapture}
        onPointerMoveCapture={handleCanvasPointerMoveCapture}
        onMouseDownCapture={handleCanvasMouseDownCapture}
        onMouseMoveCapture={handleCanvasMouseMoveCapture}
        onDoubleClickCapture={handleCanvasDoubleClick}
        onPointerCancelCapture={() => { nodePointerGestureRef.current = null; }}
        onMouseLeave={() => { nodePointerGestureRef.current = null; }}
      >
        <OpenMaterialPickerContext.Provider value={openEmptyMaterialPicker}>
        <WorkflowNodeActionContext.Provider value={workflowNodeActionContext}>
        <WorkflowNodeRenameContext.Provider value={renameNode}>
        <ReactFlow
          className={reactFlowClasses + ' ' + canvasGroupStyles.canvas + (connectionsVisible ? '' : ' ' + canvasGroupStyles.edgesHidden)}
          colorMode="dark"
          nodes={nodes}
          edges={edges}
          onNodesChange={handleNodesChange}
          onEdgesChange={handleEdgesChange}
          onSelectionStart={closeNodeConfig}
          onSelectionEnd={closeNodeConfig}
          onSelectionContextMenu={handleSelectionContextMenu}
          onSelectionDragStart={handleNodeDragStart}
          onNodeClick={handleNodeClick}
          onPaneClick={closeNodeConfig}
          onPaneContextMenu={handlePaneContextMenu}
          onNodeContextMenu={handleNodeContextMenu}
          onEdgeContextMenu={handleEdgeContextMenu}
          onNodeDragStart={handleNodeDragStart}
          onNodeDragStop={handleNodeDragStop}
          onConnect={handleConnect}
          onConnectStart={handleConnectStart}
          onConnectEnd={handleConnectEnd}
          isValidConnection={(connection) => connection.source !== connection.target}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          viewport={viewport}
          onViewportChange={setViewport}
          minZoom={minAutoFitZoom}
          selectionOnDrag
          selectionMode={SelectionMode.Partial}
          panOnDrag={[1]}
          zoomOnScroll
          zoomOnDoubleClick={false}
          proOptions={{ hideAttribution: true }}
          defaultEdgeOptions={{ type: 'workflow', markerEnd: arrowMarker }}
        >
          <Background variant={BackgroundVariant.Dots} {...canvasGrid} bgColor="var(--color-canvas)" />
          <CanvasRippleLayer ref={rippleRef} />
          <CanvasGroupsLayer
            groups={groups}
            zoom={viewport.zoom}
            selectedGroupId={selectedGroupId}
            editingGroupId={editingGroupId}
            onSelect={selectGroup}
            onStartRename={setEditingGroupId}
            onContextMenu={handleGroupContextMenu}
            onMoveStart={startMovingGroup}
            onMove={moveGroup}
            onResize={resizeGroup}
            onRename={renameGroup}
            onCancelRename={() => setEditingGroupId(null)}
          />
        </ReactFlow>
        </WorkflowNodeRenameContext.Provider>
        </WorkflowNodeActionContext.Provider>
        </OpenMaterialPickerContext.Provider>
        <input ref={materialPickerRef} hidden type="file" accept={storageUploadAccept} multiple onChange={handleMaterialPickerChange} />
        {materialImportFeedback ? (
          <p role={materialImportFeedback.error ? 'alert' : 'status'} className={`pointer-events-none absolute bottom-16 left-1/2 z-[45] max-w-[min(560px,calc(100%-32px))] -translate-x-1/2 rounded-xl bg-[#262626]/95 px-4 py-2.5 text-center text-xs shadow-[0_12px_32px_rgba(0,0,0,.45)] ${materialImportFeedback.error ? 'text-red-200' : 'text-[#ededf2]'}`}>
            {materialImportFeedback.message}
          </p>
        ) : null}
        <div className="pointer-events-none absolute bottom-16 left-[90px] font-mono text-[10px] text-muted max-[760px]:bottom-14 max-[760px]:left-[76px]">{edgeCountLabel}</div>
      </section>
      {contextMenu ? (
        <div
          ref={contextMenuRef}
          onContextMenu={(event) => event.preventDefault()}
          onKeyDown={handleContextMenuKeyDown}
          className="fixed z-[80] text-ink"
          style={{ left: contextMenu.left, top: contextMenu.top }}
        >
          <div
            ref={mainMenuRef}
            role="menu"
            aria-label={contextMenu.groupId ? '编组操作' : contextMenu.nodeList ? '添加节点' : contextMenu.pendingConnection ? '选择节点并连接' : contextMenu.selectionNodeIds ? '选中区域操作' : '画布快捷操作'}
            className={`canvas-hover-scrollbar max-h-[calc(100dvh-16px)] w-[228px] max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain rounded-[14px] border border-white/[.14] bg-panel p-1.5 shadow-[0_16px_44px_rgba(0,0,0,.52)] ${!contextMenu.nodeList && !contextMenu.pendingConnection ? 'max-[520px]:w-[calc((100vw-24px)/2)]' : ''}`}
            onFocusCapture={(event) => { if ((event.target as HTMLElement) !== nodeOptionsTriggerRef.current) setNodeOptionsOpen(false); }}
          >
          {!contextMenu.pendingConnection && !contextMenu.nodeList && !contextMenu.groupId ? (
            <>
              <button ref={nodeOptionsTriggerRef} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={nodeOptionsOpen} aria-controls={nodeOptionsOpen ? 'canvas-new-node-menu' : undefined}
                className={`flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none ${nodeOptionsOpen ? 'bg-white/[.08]' : ''}`}
                onPointerEnter={(event) => { if (event.pointerType !== 'touch') openNodeOptions(); }} onPointerLeave={scheduleCloseNodeOptions} onClick={() => openNodeOptions(true)}>
                <Plus size={15} className="text-secondary" aria-hidden="true" />
                <span>新建节点</span>
                <ChevronRight size={14} className={`ml-auto text-muted ${nodeOptionsOpen && nodeOptionsPosition.side === 'left' ? 'rotate-180' : ''}`} aria-hidden="true" />
              </button>
              <div className="mx-2 my-1 h-px bg-white/[.09]" aria-hidden="true" />
            </>
          ) : null}
          {!contextMenu.pendingConnection && !contextMenu.nodeList && !contextMenu.groupId ? (
            <>
              <button type="button" role="menuitem" disabled={!history.length} className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none disabled:opacity-35 disabled:hover:bg-transparent" onClick={() => { undo(); setContextMenu(null); setNodeOptionsOpen(false); }}>
                <Undo2 size={15} className="text-secondary" aria-hidden="true" />
                <span>撤销</span>
              </button>
              <button type="button" role="menuitem" disabled={!future.length} className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none disabled:opacity-35 disabled:hover:bg-transparent" onClick={() => { redo(); setContextMenu(null); setNodeOptionsOpen(false); }}>
                <Redo2 size={15} className="text-secondary" aria-hidden="true" />
                <span>重做</span>
              </button>
              <div className="mx-2 my-1 h-px bg-white/[.09]" aria-hidden="true" />
            </>
          ) : null}
          {contextMenu.pendingConnection || contextMenu.nodeList ? (
            <>
              <div className="px-3 py-2 text-xs text-secondary">{contextMenu.nodeList ? '添加节点' : contextMenu.pendingConnection?.handleType === 'source' ? '添加下游节点' : '添加上游节点'}</div>
              {nodePalette.map(({ kind, label }) => (
                <button key={kind} role="menuitem" className="flex min-h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs text-ink transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => addNodeFromMenu(kind)}>
                  <WorkflowNodeIcon kind={kind} size={15} className="text-secondary" />{label}
                </button>
              ))}
            </>
          ) : null}
          {contextMenu.groupId ? (
            <>
              <button role="menuitem" className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => { setSelectedGroupId(contextMenu.groupId!); setSelectedNodeId(null); setNodes(hideAndClearNodeSelection); setEditingGroupId(contextMenu.groupId!); setContextMenu(null); }}>
                <Iconfont name="icon-bianzu" size={15} className="text-secondary" />
                <span>重命名编组</span>
              </button>
              <button role="menuitem" className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => ungroup(contextMenu.groupId!)}>
                <Iconfont name="icon-bianzu" size={15} className="text-secondary" />
                <span>取消编组</span>
              </button>
            </>
          ) : null}
          {contextMenu.selectionNodeIds ? (
            <>
              {contextMenu.selectionNodeIds.length > 1 ? (
                <button role="menuitem" className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => createGroupFromSelection()}>
                  <Iconfont name="icon-bianzu" size={15} className="text-secondary" />
                  <span>编组</span>
                </button>
              ) : null}
              <button role="menuitem" className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={duplicateSelection}>
                <Copy size={15} className="text-secondary" />
                <span>一键复制</span>
                <span className="ml-auto text-[10px] text-muted">{contextMenu.selectionNodeIds.length} 个节点</span>
              </button>
              <button role="menuitem" className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => { arrangeNodes(contextMenu.selectionNodeIds); setContextMenu(null); }}>
                <Grid3X3 size={15} className="text-secondary" />
                <span>整理选中节点</span>
              </button>
            </>
          ) : !contextMenu.groupId && !contextMenu.selectionNodeIds ? (
            <>
          <button role="menuitem" className="flex h-10 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => { setContextMenu(null); setNodeOptionsOpen(false); arrangeNodes(); }}>
            <Grid3X3 size={15} className="text-secondary" />
            <span>一键整理</span>
          </button>
            </>
          ) : null}
          </div>
          {nodeOptionsOpen && !contextMenu.pendingConnection && !contextMenu.nodeList ? (
            <div className={`fixed ${nodeOptionsPosition.side === 'right' ? 'pl-2' : 'pr-2'}`} style={{ left: nodeOptionsPosition.left, top: nodeOptionsPosition.top }} onPointerEnter={keepNodeOptionsOpen} onPointerLeave={scheduleCloseNodeOptions}>
              <div ref={nodeOptionsMenuRef} id="canvas-new-node-menu" role="menu" aria-label="新建节点类型" className="canvas-hover-scrollbar max-h-[calc(100dvh-16px)] w-[228px] overflow-y-auto overscroll-contain rounded-[14px] border border-white/[.14] bg-panel p-1.5 shadow-[0_16px_44px_rgba(0,0,0,.52)] max-[520px]:w-[calc((100vw-24px)/2)]">
                {nodePalette.map(({ kind, label }) => (
                  <button key={kind} type="button" role="menuitem" className="flex h-9 w-full items-center gap-3 rounded-[9px] px-3 text-left text-xs transition-colors hover:bg-white/[.08] focus-visible:bg-white/[.08] focus-visible:outline-none" onClick={() => addNodeFromMenu(kind)}>
                    <WorkflowNodeIcon kind={kind} size={15} className="text-secondary" />{label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      <AgentPanel isOpen={agentOpen} messages={messages} prompt={prompt} isLoading={agent.isLoading} streamingMessageId={agent.streamingMessageId} onPromptChange={setPrompt}
        chatModel={chatModel} chatModels={chatModels} onChatModelChange={setSelectedChatModel}
        dockedBottom={agentDockedBottom} onToggleDock={() => setAgentDockedBottom((bottom) => !bottom)}
        generation={agentGeneration}
        attachments={agentMaterials.attachments} isUploading={agentMaterials.isUploading} uploadError={agentMaterials.error}
        onUpload={agentMaterials.upload} onRemoveAttachment={agentMaterials.remove}
        imageCandidates={agentImages} activeNodeId={selectedNodeId} nodes={nodes} edges={edges} onFocusNode={(id) => focusAgentNodeIds([id])}
        onSend={sendAgentMessage} onToggle={() => setAgentOpen((open) => !open)} sessions={agentSessions} draftSession={agentSessionDraft} activeSessionId={activeAgentSessionId}
        onSelectSession={selectAgentSession} onNewSession={newAgentSession} onDeleteSession={deleteAgentSession}
        composerReferences={composerReferences} onComposerReferencesAdded={clearComposerReferences}
        onStop={() => agent.stop(activeAgentSessionId)} />
      <div data-canvas-controls role="group" className={`absolute bottom-5 ${assetManagerOpen ? 'left-[calc(var(--canvas-assets-width)_+_18px)] max-[760px]:left-[calc(var(--canvas-assets-width)_+_8px)]' : 'left-[18px] max-[760px]:left-2'} z-[25] flex h-9 items-center gap-1 rounded-xl border border-white/[.13] bg-panel/80 px-[3px] shadow-[0_12px_34px_rgba(0,0,0,0.32)] backdrop-blur-lg max-[760px]:bottom-3 max-[760px]:z-30 ${hideObscuredCanvasControls}`} aria-label="画布操作">
        <button type="button" className={canvasControlButtonClasses} onClick={() => flow.zoomOut()} aria-label="缩小画布" title="缩小画布"><Minus size={14} aria-hidden="true" /></button>
        <span className="min-w-11 text-center font-mono text-xs tabular-nums text-[#f0f1f2]" aria-label={`缩放比例 ${Math.round(viewport.zoom * 100)}%`}>{Math.round(viewport.zoom * 100)}%</span>
        <button type="button" className={canvasControlButtonClasses} onClick={() => flow.zoomIn()} aria-label="放大画布" title="放大画布"><Plus size={14} aria-hidden="true" /></button>
        <span className="mx-px h-4 w-px shrink-0 bg-white/15" aria-hidden="true" />
        <button type="button" className={canvasControlButtonClasses + ' aria-pressed:bg-white/[.13]'}
          onClick={() => setConnectionsVisible((visible) => !visible)}
          aria-pressed={!connectionsVisible}
          aria-label={connectionsVisible ? '隐藏连接线' : '显示连接线'}
          title={connectionsVisible ? '隐藏连接线' : '显示连接线'}>
          {connectionsVisible ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
        </button>
        <button type="button" className={canvasControlButtonClasses} onClick={centerCanvas} aria-label="回到画布中心" title="回到画布中心"><Scan size={14} aria-hidden="true" /></button>
        <button type="button" className={canvasControlButtonClasses + ' aria-pressed:bg-white/[.13]'} onClick={() => setMiniMapVisible((visible) => !visible)} aria-pressed={miniMapVisible} aria-controls={miniMapVisible ? 'canvas-minimap' : undefined} aria-label={miniMapVisible ? '隐藏小地图' : '显示小地图'} title={miniMapVisible ? '隐藏小地图' : '显示小地图'}>
          <Iconfont name="icon-xiaoditu" size={14} />
        </button>
        {miniMapVisible ? (
          <div ref={miniMapContainer} id="canvas-minimap" className={`absolute -bottom-px left-full ml-1 w-[clamp(64px,calc(100vw_-_364px),176px)] max-[420px]:bottom-10 ${agentOpen ? 'max-[900px]:w-[clamp(64px,calc(100vw_-_668px),176px)]' : ''}`}>
            <MiniMap
              pannable
              zoomable
              ariaLabel="小地图"
              nodeColor={miniMapColor}
              bgColor="rgba(23,23,23,.96)"
              maskColor="rgba(0,0,0,.7)"
              style={{ position: 'static', margin: 0, width: miniMapWidth, height: Math.round(miniMapWidth * 0.75) }}
              className="box-content rounded-[10px] border border-white/[.12]"
            />
          </div>
        ) : null}
      </div>
    </main>
  );
}

export function CanvasEditor(props: CanvasEditorProps) {
  return <ReactFlowProvider initialNodes={props.initialCanvas.nodes} initialEdges={props.initialCanvas.edges}><CanvasEditorContent {...props} /></ReactFlowProvider>;
}
