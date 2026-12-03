'use client';

import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, ChevronDown, ChevronRight, Circle, CircleAlert, Clock3, LoaderCircle, MessageSquarePlus, Minus, PanelBottom, PanelRight, Send, Square, Upload, X } from 'lucide-react';
import { Iconfont } from '@/components/Iconfont';
import { getImagePointsCost } from '@/features/points/pricing';
import type { AgentAttachment, AgentExecutionStep, AgentImageSetProposal, AgentMessage, AgentSession, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { agentMaterialAccept } from '@/features/agent/materials';
import { getAgentOutputNodeId, getAgentTaskStatus } from '@/features/agent/workflows';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { PromptReferenceEditor, PromptReferenceText, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { AgentMaterialList, AgentMaterialTags } from './AgentMaterialList';
import { AgentWorkflowCard } from './AgentWorkflowCard';
import { AgentGenerationResult, AgentOutputThumbnail, getAgentTaskOutputs } from './AgentGenerationResult';
import { AgentGenerationPicker } from './AgentGenerationPicker';
import type { useAgentGenerationSettings } from '@/features/agent/use-agent-generation-settings';
import styles from './AgentPanel.module.css';

const suggestions = ['帮我搭建一个文生图流程', '帮我搭建一个文生视频流程', '根据参考视频复刻人物动作'];

function getSessionTitle(session: AgentSession) {
  const firstTask = session.messages.map((message) => message.workflow ?? message.workflows?.[0]).find((task) => task !== undefined);
  const hasUserQuestion = session.messages.some((message) => message.role === 'user');
  return firstTask?.plan.title.trim() || (session.title === '默认会话' || !hasUserQuestion ? '新会话' : session.title || '新会话');
}

function getVisibleMessageText(message: AgentMessage) {
  if (!message.skillCallout) return message.text;
  const prefixes = [
    `使用技能：${message.skillCallout.name}`,
    `使用技能: ${message.skillCallout.name}`,
  ];
  const prefix = prefixes.find((value) => message.text.startsWith(value));
  return prefix ? message.text.slice(prefix.length).trimStart() : message.text;
}

function getMessageMaterialTags(message: AgentMessage, candidates: PromptReferenceCandidate[]) {
  const mentionedNames = new Set(extractMentionedReferenceNames(message.text).map((name) => name.toLocaleLowerCase()));
  return (message.attachments ?? []).flatMap((asset) => {
    const referenceName = candidates.find((candidate) => candidate.nodeId === asset.url)?.referenceName;
    if (referenceName && mentionedNames.has(referenceName.toLocaleLowerCase())) return [];
    return [{ ...asset, name: referenceName ? `@${referenceName}` : asset.name }];
  });
}

function groupLegacyImageSetMessages(messages: AgentMessage[]) {
  const proposalByNode = new Map<string, string>();
  for (const { imageSetProposal } of messages) {
    if (imageSetProposal?.status !== 'confirmed') continue;
    for (const item of imageSetProposal.items) proposalByNode.set(`image-${imageSetProposal.id}-${item.id}`, imageSetProposal.id);
  }
  if (!proposalByNode.size) return messages;

  const visibleMessages: AgentMessage[] = [];
  let previousProposal: string | undefined;
  for (const message of messages) {
    const { workflow, ...rest } = message;
    const proposal = workflow && !workflow.revision && message.role === 'assistant' && !message.workflows?.length
      ? proposalByNode.get(getAgentOutputNodeId(workflow)) : undefined;
    if (proposal && workflow) {
      const previousGroup = visibleMessages.at(-1)?.workflows;
      if (proposal === previousProposal && previousGroup) previousGroup.push(workflow);
      else visibleMessages.push({ ...rest, workflows: [workflow] });
    } else {
      visibleMessages.push(message);
    }
    previousProposal = proposal;
  }
  return visibleMessages;
}

function SkillCallout({ callout, showStage }: { callout: NonNullable<AgentMessage['skillCallout']>; showStage: boolean }) {
  return (
    <div data-agent-skill-callout className="flex min-h-8 w-full max-w-full items-center gap-2 text-[14px] font-medium text-secondary" role="status">
      <Iconfont name="icon-yushewenti4" size={15} className="shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">使用技能：{callout.name}</span>
      {showStage && callout.status === 'running' ? <LoaderCircle size={15} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
        : callout.status === 'failed' ? <CircleAlert size={15} className="shrink-0 text-red-300" aria-hidden="true" /> : null}
      {showStage && callout.status === 'running' ? <span className="text-[13px]">正在{executionStepLabels[callout.stage ?? 'planning']}</span>
        : callout.status === 'failed' ? <span className="sr-only">执行失败</span> : null}
    </div>
  );
}

const executionStepLabels: Record<AgentExecutionStep['id'], string> = {
  routing: '理解需求与素材', research: '检索商品资料', vision: '分析参考图', planning: '规划工单',
  revision: '修改图片提示词', proposal: '处理已有方案', canvas: '准备画布节点',
  depth: '捕捉参考视频深度', generation: '执行生成工单', summary: '汇总生成结果',
};

const executionStatusLabels: Record<AgentExecutionStep['status'], string> = {
  running: '进行中', complete: '已完成', failed: '未完成', cancelled: '已停止',
};

function ExecutionSteps({ steps }: { steps: AgentExecutionStep[] }) {
  const last = steps.at(-1);
  if (!last) return null;
  const failed = steps.some(({ id, status }) => id !== 'vision' && id !== 'research' && status === 'failed');
  const label = last.status === 'running' ? `正在${executionStepLabels[last.id]}`
    : last.status === 'complete' && failed ? '未完成' : executionStatusLabels[last.status];
  return (
    <details className="group/execution min-w-0 text-[14px] text-secondary">
      <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden" aria-label={`${label}，查看执行步骤`}>
        {last.status === 'running' ? <LoaderCircle size={15} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" /> : null}
        <span role="status">{label}</span>
        <ChevronRight size={14} className="shrink-0 group-open/execution:rotate-90" aria-hidden="true" />
      </summary>
      <ol aria-label="执行步骤" className="grid gap-1.5 py-1 pl-2">
        {steps.map(({ id, status }) => (
          <li key={id} className="flex min-w-0 items-center gap-2">
            {status === 'complete' ? <Check size={14} className="shrink-0" aria-hidden="true" />
              : status === 'failed' ? <CircleAlert size={14} className="shrink-0" aria-hidden="true" />
              : <Circle size={14} className="shrink-0" aria-hidden="true" />}
            <span className="min-w-0 flex-1">{executionStepLabels[id]}</span>
            <span className="shrink-0 text-muted">{executionStatusLabels[status]}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function getImageSetProductInfoRows(productInfo: AgentImageSetProposal['productInfo']) {
  if (!productInfo) return [];
  if (Array.isArray(productInfo)) return productInfo;
  return [
    { label: '商品', values: [productInfo.product] },
    { label: '类目', values: [productInfo.category] },
    { label: '卖点池', values: productInfo.sellingPoints },
    { label: '服务人群', values: [productInfo.audience] },
    { label: '使用场景', values: productInfo.usageScenarios },
  ];
}

const imageTaskStatusLabels = {
  ready: '等待生成',
  generating: '正在生成',
  succeeded: '已完成',
  failed: '生成失败',
  stale: '画布已变更',
  cancelled: '已取消',
  superseded: '已有新版本',
} as const;

function ImageWorkflowGroup({ tasks, nodes, nodesById, edges }: {
  tasks: NonNullable<AgentMessage['workflows']>;
  nodes: WorkflowNode[];
  nodesById: Map<string, WorkflowNode>;
  edges: WorkflowEdge[];
}) {
  const entries = tasks.flatMap((task) => {
    if (task.kind === 'video') return [];
    const node = nodesById.get(task.imageNodeId);
    const status = getAgentTaskStatus(task, nodes, edges);
    const outputs = status === 'succeeded' ? getAgentTaskOutputs(task, node, nodesById) : [];
    const count = task.plan.count ?? 1;
    const points = task.result?.pointsSpent ?? (outputs.length ? getImagePointsCost(task.plan.model, outputs.length) : undefined);
    return [{ task, node, status, outputs, count, points }];
  });
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const generating = entries.reduce((sum, entry) => sum + (entry.status === 'generating' ? entry.count : 0), 0);
  const ready = entries.reduce((sum, entry) => sum + (entry.status === 'ready' ? entry.count : 0), 0);
  const succeeded = entries.reduce((sum, entry) => sum + entry.outputs.length, 0);
  const failed = entries.reduce((sum, entry) => sum + (entry.status === 'failed' || entry.status === 'stale'
    ? entry.count : entry.status === 'succeeded' ? Math.max(0, entry.count - entry.outputs.length) : 0), 0);
  const stopped = total - generating - ready - succeeded - failed;
  const complete = succeeded >= total;
  const active = generating > 0 || ready > 0;
  const label = generating ? '正在生成' : ready ? '正在准备生成' : complete ? '已完成' : failed ? '有图片生成失败' : '已停止';
  const statusIcon = active ? <LoaderCircle size={16} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
    : complete ? <Check size={16} className="shrink-0" aria-hidden="true" />
    : failed ? <CircleAlert size={16} className="shrink-0 text-red-300" aria-hidden="true" />
    : <Circle size={16} className="shrink-0" aria-hidden="true" />;

  return (
    <details className="group/workflows w-full min-w-0">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[14px] font-medium text-secondary focus-visible:outline-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">
        {statusIcon}
        <span role="status">{label}</span>
        <ChevronRight size={14} className="shrink-0 motion-safe:transition-transform group-open/workflows:rotate-90" aria-hidden="true" />
      </summary>
      <div>
        <p className="px-1 py-2.5 text-[14px] text-secondary">{succeeded} / {total} 张完成{generating ? ` · ${generating} 张生成中` : ''}{failed ? ` · ${failed} 张失败` : ''}{stopped > 0 ? ` · ${stopped} 张已停止` : ''}</p>
        <ol className="grid">
          {entries.map(({ task, node, status, outputs, count, points }) => (
            <li key={task.id} className="relative min-w-0">
              <details className="group/item text-[14px] text-secondary">
                <summary title={task.plan.title} className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 focus-visible:outline-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">
                  {status === 'succeeded' ? <AgentOutputThumbnail media={outputs[0]?.media} />
                    : status === 'failed' || status === 'stale' ? <CircleAlert size={14} className="shrink-0 text-red-300" aria-hidden="true" />
                    : status === 'generating' ? <LoaderCircle size={14} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                    : status === 'ready' ? <Clock3 size={14} className="shrink-0" aria-hidden="true" />
                    : <Circle size={14} className="shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate group-open/item:whitespace-normal group-open/item:[overflow-wrap:anywhere]">{task.plan.title}</span>
                  <span className="sr-only">{imageTaskStatusLabels[status]}，查看提示词与生成设置</span>
                  <ChevronRight size={13} className="shrink-0 motion-safe:transition-transform group-open/item:rotate-90" aria-hidden="true" />
                  {points !== undefined ? (
                    <span className="ml-1 inline-flex min-w-9 shrink-0 items-center justify-end gap-1 tabular-nums" aria-label="生成消耗积分">
                      <Iconfont name="icon-jifen" size={14} />
                      {points}
                    </span>
                  ) : null}
                </summary>
                <div className="px-6 pb-3">
                  <p className="break-words text-muted">{imageTaskStatusLabels[status]} · {task.plan.model} · {task.plan.size} / {task.plan.aspectRatio} / {count} 张</p>
                  {entries.length === 1 ? <p className="mt-1 [overflow-wrap:anywhere]">{task.plan.summary}</p> : null}
                  <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">{task.plan.prompt}</p>
                </div>
              </details>
              {status === 'failed' || status === 'stale' ? <p className="break-words px-6 pb-2 text-[14px] leading-relaxed text-red-200">{node?.data.imageError || task.error || '生成已停止，请检查画布后重试。'}</p> : null}
            </li>
          ))}
        </ol>
      </div>
    </details>
  );
}

function ImageSetProposalCard({ proposal }: {
  proposal: AgentImageSetProposal;
}) {
  const productInfoRows = getImageSetProductInfoRows(proposal.productInfo);
  const rows = [...proposal.items.reduce((groups, item) => {
    const group = groups.get(item.slot) ?? [];
    group.push(item);
    groups.set(item.slot, group);
    return groups;
  }, new Map<string, AgentImageSetProposal['items']>())];

  return (
    <section className="w-full min-w-0" aria-label="图片组方案">
      <h3 className="text-[14px] font-semibold text-ink">{proposal.title} · {proposal.items.length} 张</h3>
      <details open className="group/plan mt-2 min-w-0 text-[14px] text-secondary">
        <summary className="flex min-h-9 cursor-pointer items-center gap-2 text-secondary focus-visible:outline-2 focus-visible:outline-white">查看方案详情 <ChevronRight size={14} className="shrink-0 transition-transform group-open/plan:rotate-90" aria-hidden="true" /></summary>
        <div className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          <p className="leading-relaxed">{proposal.summary}</p>
          {productInfoRows.length ? (
            <section aria-labelledby={`product-info-${proposal.id}`}>
              <h4 id={`product-info-${proposal.id}`} className="font-semibold text-ink">提取的商品信息</h4>
              <dl className="mt-2 grid gap-2">
                {productInfoRows.map((row, index) => (
                  <div key={`${row.label}-${index}`} className="flex min-w-0 flex-wrap gap-x-2">
                    <dt className="shrink-0 font-semibold text-ink">{row.label}</dt>
                    <dd className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {row.values.length <= 1 ? row.values[0] || '未提供'
                        : <ol className="list-inside list-decimal space-y-1">{row.values.map((value, valueIndex) => <li key={valueIndex} className="break-words">{value}</li>)}</ol>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          <section aria-label="图片方案">
            <h4 className="font-semibold text-ink">图片方案（共 {proposal.items.length} 张）</h4>
            <div data-image-set-table-scroll className="mt-2 block w-full min-w-0 max-w-full overflow-x-auto [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]">
              <table className="w-full min-w-[520px] border-collapse text-left">
                <thead>
                  <tr className="text-ink">
                    <th scope="col" className="border border-white/[.12] px-3 py-2 font-semibold">图位</th>
                    <th scope="col" className="w-20 border border-white/[.12] px-3 py-2 font-semibold">数量</th>
                    <th scope="col" className="border border-white/[.12] px-3 py-2 font-semibold">内容方向</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(([slot, items]) => (
                    <tr key={slot}>
                      <th scope="row" className="border border-white/[.12] px-3 py-2 font-medium text-ink">{slot}</th>
                      <td className="border border-white/[.12] px-3 py-2 tabular-nums">{items.length}</td>
                      <td className="border border-white/[.12] px-3 py-2 [overflow-wrap:anywhere]">{items.map((item) => item.direction).join('；')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <p className="leading-relaxed"><span className="font-semibold text-ink">整体风格</span>：{proposal.globalStyle}</p>
          {proposal.status === 'awaiting_confirmation'
            ? <p className="leading-relaxed">回复“确认”即可按此方案开始生成，也可以继续提出修改。</p>
            : <p role="status" className="leading-relaxed">{proposal.status === 'confirmed' ? '已确认，开始生成。' : '此方案已更新。'}</p>}
        </div>
      </details>
    </section>
  );
}

function AgentPanelResizeHandle({ bottom, panelId }: { bottom: boolean; panelId: string }) {
  const drag = useRef<{ pointerId: number; position: number; size: number } | null>(null);
  const dimension = bottom ? 'height' : 'width';
  const getSize = (panel: HTMLElement) => bottom ? panel.offsetHeight : panel.offsetWidth;
  const setSize = (handle: HTMLDivElement, size: number) => {
    const canvas = handle.parentElement?.parentElement;
    if (!canvas) return;
    const max = bottom ? canvas.clientHeight : canvas.clientWidth / 2;
    canvas.style.setProperty(`--canvas-agent-resize-${dimension}`, `${Math.max(0, Math.min(size, max))}px`);
  };
  const positionOf = (event: ReactPointerEvent<HTMLDivElement>) => bottom ? event.clientY : event.clientX;

  return (
    <div role="separator" aria-controls={panelId} aria-orientation={bottom ? 'horizontal' : 'vertical'}
      aria-label={bottom ? '调整 AI助手高度' : '调整 AI助手宽度'} tabIndex={0}
      className={`${styles.handle} ${bottom ? styles.heightHandle : styles.widthHandle} pointer-events-auto`}
      onPointerDown={(event) => {
        const handle = event.currentTarget;
        if (event.button !== 0 || drag.current || !handle.parentElement) return;
        event.preventDefault();
        event.stopPropagation();
        drag.current = { pointerId: event.pointerId, position: positionOf(event), size: getSize(handle.parentElement) };
        handle.setPointerCapture(event.pointerId);
        handle.dataset.dragging = '';
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointerId === event.pointerId) setSize(event.currentTarget, start.size + start.position - positionOf(event));
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        delete event.currentTarget.dataset.dragging;
      }}
      onKeyDown={(event) => {
        const panel = event.currentTarget.parentElement;
        if (!panel) return;
        const size = getSize(panel);
        const bigger = bottom ? 'ArrowUp' : 'ArrowLeft';
        const smaller = bottom ? 'ArrowDown' : 'ArrowRight';
        const nextSize = event.key === bigger ? size + 24
          : event.key === smaller ? size - 24
          : event.key === 'Home' ? 0
          : event.key === 'End' ? Number.POSITIVE_INFINITY : undefined;
        if (nextSize === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        setSize(event.currentTarget, nextSize);
      }} />
  );
}

export function AgentPanel({
  isOpen, messages, prompt, isLoading, onPromptChange, onSend, onStop, onToggle, chatModel,
  dockedBottom, onToggleDock,
  attachments, isUploading, uploadError, onUpload, onRemoveAttachment,
  imageCandidates, nodes, edges, onFocusWorkflow, onFocusNode,
  generation, sessions, draftSession, activeSessionId, onSelectSession, onNewSession, onDeleteSession,
}: {
  isOpen: boolean;
  messages: AgentMessage[];
  prompt: string;
  isLoading: boolean;
  chatModel?: string;
  onPromptChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  onToggle: () => void;
  dockedBottom: boolean;
  onToggleDock: () => void;
  attachments: AgentAttachment[];
  isUploading: boolean;
  uploadError: string;
  onUpload: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  imageCandidates: PromptReferenceCandidate[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  onFocusWorkflow: (id: string) => void;
  onFocusNode: (id: string) => void;
  generation: ReturnType<typeof useAgentGenerationSettings>;
  sessions: AgentSession[];
  draftSession: AgentSession | null;
  activeSessionId: string;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
  onDeleteSession: (id: string) => void;
}) {
  const materialInput = useRef<HTMLInputElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const conversationContent = useRef<HTMLDivElement>(null);
  const followConversation = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const sessionSelector = useRef<HTMLDivElement>(null);
  const sessionTrigger = useRef<HTMLButtonElement>(null);
  const [sessionMenuOpen, setSessionMenuOpen] = useState(false);
  const panelId = useId();
  const sessionMenuId = useId();
  const panelPresent = useElasticPopover(isOpen, true, panel, trigger);
  const activeSession = sessions.find((session) => session.id === activeSessionId)
    ?? (draftSession?.id === activeSessionId ? draftSession : undefined);
  const activeTitle = activeSession ? getSessionTitle({ ...activeSession, messages }) : '新会话';
  const visibleMessages = useMemo(() => groupLegacyImageSetMessages(messages), [messages]);
  const textNodes = useMemo(() => nodes.flatMap((node) => {
    if (node.data.kind !== 'prompt') return [];
    const content = node.data.analysis?.trim() || node.data.body.trim();
    return content ? [{ nodeId: node.id, title: node.data.title || '文本', content }] : [];
  }), [nodes]);
  useEffect(() => {
    if (followConversation.current && conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight;
  }, [messages, isLoading, isOpen]);
  useEffect(() => {
    const content = conversationContent.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (followConversation.current && conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [panelPresent]);
  useEffect(() => {
    if (!sessionMenuOpen) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !sessionSelector.current?.contains(event.target)) setSessionMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setSessionMenuOpen(false);
      sessionTrigger.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside, true);
    document.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true);
      document.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [sessionMenuOpen]);
  const send = () => {
    if (isLoading || isUploading || !generation.ready) return;
    followConversation.current = true;
    onSend();
  };
  const nodesById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);

  return (
    <>
      <button ref={trigger} type="button" data-canvas-assistant-trigger aria-expanded={isOpen} aria-controls={panelPresent ? panelId : undefined} onClick={onToggle}
        className={`absolute right-[18px] bottom-5 z-20 flex h-[34px] w-[100px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-linear-to-r from-white to-[#c4b5fd] text-[14px] font-semibold text-[#241e34] transition-[filter] hover:brightness-105 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none max-[760px]:right-2 max-[760px]:bottom-3 ${isOpen ? 'invisible' : ''}`}>
        <Iconfont name="icon-ait_aizhushou" size={20} className="text-[#6d28d9]" />
        <span>AI助手</span>
      </button>
      {panelPresent ? (
        <aside id={panelId} data-canvas-overlay={isOpen ? dockedBottom ? 'bottom' : 'right' : undefined} inert={!isOpen}
          className={`pointer-events-none absolute ${dockedBottom ? `${styles.bottom} z-30` : 'inset-y-[var(--canvas-edge-gap)] right-[var(--canvas-edge-gap)] z-20 w-[var(--canvas-agent-width)]'}`} aria-label="AI助手">
          {isOpen ? <AgentPanelResizeHandle key={String(dockedBottom)} bottom={dockedBottom} panelId={panelId} /> : null}
          <div ref={panel} className={`flex h-full min-h-0 flex-col rounded-[22px] border border-white/[.14] bg-panel/85 backdrop-blur-2xl ${isOpen ? 'pointer-events-auto' : ''}`}>
            <header className="flex h-[58px] shrink-0 items-center justify-between gap-3 border-b border-white/[.06] px-3">
              <div ref={sessionSelector} className="relative min-w-0 flex-1">
                <button ref={sessionTrigger} type="button" aria-expanded={sessionMenuOpen} aria-controls={sessionMenuId} aria-haspopup="true"
                  onClick={() => setSessionMenuOpen((open) => !open)}
                  className="flex h-10 w-full min-w-0 items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-medium text-ink transition-colors hover:bg-white/[.06] focus-visible:outline-2 focus-visible:outline-white">
                  <span className="min-w-0 flex-1 truncate" title={activeTitle}>{activeTitle}</span>
                  <ChevronDown size={17} className={`shrink-0 text-secondary transition-transform ${sessionMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {sessionMenuOpen ? <div id={sessionMenuId} role="group" aria-label="Agent 会话" className="absolute left-0 top-[calc(100%+6px)] z-50 max-h-[min(45vh,320px)] w-full min-w-[220px] overflow-y-auto rounded-[12px] bg-[#242424] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,.48)] [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]">
                  {sessions.map((session) => {
                    const selected = session.id === activeSessionId;
                    const title = getSessionTitle(session);
                    return <div key={session.id} className={`group/session relative flex min-h-11 items-center rounded-[10px] transition-colors hover:bg-white/[.08] focus-within:bg-white/[.08] ${selected ? 'bg-white/[.09]' : ''}`}>
                      <button type="button" aria-current={selected ? 'true' : undefined} disabled={isLoading && !selected}
                        onClick={() => { onSelectSession(session.id); setSessionMenuOpen(false); }}
                        className="flex min-h-11 min-w-0 flex-1 items-center rounded-[10px] pl-3 pr-11 text-left text-[14px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white">
                        <span className="truncate" title={title}>{title}</span>
                      </button>
                      {selected ? <Check size={18} className="pointer-events-none absolute right-[13px] text-ink group-hover/session:hidden group-focus-within/session:hidden [@media(hover:none)]:hidden" aria-hidden="true" /> : null}
                      <button type="button" aria-label={`删除会话 ${title}`} title="删除会话"
                        onClick={() => { onDeleteSession(session.id); setSessionMenuOpen(false); sessionTrigger.current?.focus(); }}
                        className="pointer-events-none absolute right-0 grid size-11 cursor-pointer place-items-center rounded-[10px] text-secondary opacity-0 group-hover/session:pointer-events-auto group-hover/session:opacity-100 group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                        <X size={18} aria-hidden="true" />
                      </button>
                    </div>;
                  })}
                </div> : null}
              </div>
              <button type="button" className="grid size-10 shrink-0 place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onClick={onNewSession} disabled={isLoading || sessions.length >= 20 || Boolean(draftSession && (prompt.trim() || attachments.length))} aria-label="新建会话" title={draftSession && (prompt.trim() || attachments.length) ? '先发送问题或素材以创建会话' : '新建会话'}>
                <MessageSquarePlus size={21} aria-hidden="true" />
              </button>
              <button type="button" className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:outline-white"
                onClick={onToggleDock} aria-label={dockedBottom ? '停靠到右侧' : '停靠到底部中心'} title={dockedBottom ? '停靠到右侧' : '停靠到底部中心'}>
                {dockedBottom ? <PanelRight size={17} aria-hidden="true" /> : <PanelBottom size={17} aria-hidden="true" />}
              </button>
              <button type="button" className="grid size-8 place-items-center rounded-[10px] text-muted transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white" onClick={() => {
                onToggle();
                requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
              }} aria-label="收起 AI助手" title="收起 AI助手"><Minus size={17} aria-hidden="true" /></button>
            </header>
            <div ref={conversation} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3 pt-1 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"
              onScroll={() => { const el = conversation.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 64) followConversation.current = true; }}
              onWheel={(event) => { if (event.deltaY < 0) followConversation.current = false; }}
              onPointerDown={() => { followConversation.current = false; }}
              onTouchStart={() => { followConversation.current = false; }}
              onClick={(event) => {
                if (event.target instanceof Element && event.target.closest('summary')) followConversation.current = false;
              }}
              onKeyDown={(event) => {
                if (['PageUp', 'Home', 'ArrowUp'].includes(event.key)) followConversation.current = false;
                if (event.key === ' ' && event.target instanceof HTMLElement && event.target.matches('summary')) {
                  event.stopPropagation();
                }
              }}
              aria-live="polite" aria-busy={isLoading}>
              <div ref={conversationContent} className="min-w-0 max-w-full">
              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-[10px]">
                {visibleMessages.map((message, index) => {
                  const workflow = message.workflow;
                  const imageTasks = message.workflows?.length ? message.workflows : workflow && workflow.kind !== 'video' ? [workflow] : undefined;
                  const videoTask = workflow?.kind === 'video' ? workflow : undefined;
                  const messageText = getVisibleMessageText(message);
                  const materialTags = message.role === 'user' ? getMessageMaterialTags(message, imageCandidates) : [];
                  const videoNode = videoTask ? nodesById.get(videoTask.videoNodeId) : undefined;
                  const motionNode = videoTask?.motionNodeId ? nodesById.get(videoTask.motionNodeId) : undefined;
                  const resultTasks = imageTasks ?? (videoTask ? [videoTask] : undefined);
                  const waiting = isLoading && index === visibleMessages.length - 1 && !message.skillCallout && !message.executionSteps?.length;
                  return (
                  <div className={`flex w-full min-w-0 flex-col gap-2 ${message.role === 'user' ? 'items-end' : 'items-stretch'}`} key={message.id ?? `${message.role}-${index}`}>
                    {message.skillCallout && !message.skillCallout.reused ? <SkillCallout callout={message.skillCallout} showStage={!message.executionSteps?.length} /> : null}
                    {message.executionSteps?.length ? <ExecutionSteps steps={message.executionSteps} /> : null}
                    {!imageTasks && !message.imageSetProposal && (messageText || materialTags.length || waiting) ? <div data-agent-message-text className={`min-w-0 max-w-[92%] text-[14px] leading-[1.65] ${message.role === 'user' ? 'rounded-xl bg-white/[.08] px-2.5 py-2 text-[#f0f1f2]' : 'text-secondary'}`}>
                      {materialTags.length ? <div className="mb-1.5"><AgentMaterialTags attachments={materialTags} /></div> : null}
                      <div className="whitespace-pre-wrap break-words"><PromptReferenceText value={messageText || (waiting ? '正在解析需求与素材引用…' : '')} candidates={imageCandidates} largeText /></div>
                    </div> : null}
                    {message.imageSetProposal ? <ImageSetProposalCard proposal={message.imageSetProposal} /> : null}
                    {imageTasks ? <ImageWorkflowGroup tasks={imageTasks} nodes={nodes} nodesById={nodesById} edges={edges} />
                      : videoTask ? <AgentWorkflowCard task={videoTask} status={getAgentTaskStatus(videoTask, nodes, edges)} error={videoNode?.data.videoError}
                        stage={(motionNode?.data.motionCaptureStatus === 'processing' ? motionNode.data.motionCaptureStage : undefined) || videoNode?.data.videoGenerationStage}
                        onFocus={() => onFocusWorkflow(videoTask.id)} /> : null}
                    {resultTasks ? <AgentGenerationResult message={message} tasks={resultTasks} nodes={nodesById} onFocus={onFocusNode} /> : null}
                  </div>
                  );
                })}
              </div>
              {messages.length <= 1 ? <div className="mt-4 grid gap-2" aria-label="建议提问">
                {suggestions.map((suggestion) => (
                  <button key={suggestion} className="flex items-center justify-between rounded-[10px] bg-white/[.03] px-3 py-[10px] text-left text-[14px] text-secondary transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" onClick={() => {
                    generation.setSettings((current) => ({ ...current, kind: suggestion.includes('视频') ? 'video' : 'image' }));
                    onPromptChange(suggestion);
                  }}>
                    {suggestion}<ChevronRight size={13} />
                  </button>
                ))}
              </div> : null}
              </div>
            </div>
            <form className="shrink-0 p-2.5" onSubmit={(event) => { event.preventDefault(); send(); }}>
              <input ref={materialInput} type="file" accept={agentMaterialAccept} multiple hidden aria-label="选择 Agent 素材" onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length) onUpload(files);
              }} />
              {attachments.length ? <div className="mb-3 max-h-[min(9rem,22dvh)] overflow-y-auto overscroll-contain p-0.5 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"><AgentMaterialList attachments={attachments} onRemove={onRemoveAttachment} disabled={isLoading || isUploading} /></div> : null}
              <PromptReferenceEditor value={prompt} candidates={imageCandidates} textNodes={textNodes} onChange={onPromptChange} menuPlacement="top" largeText
                ariaLabel="发送给 AI助手" placeholder="描述创作需求，输入 @ 引用素材…" emptyHint="当前画布没有匹配的可用素材"
                onSubmit={send}
                footer={
                  <div className="flex items-center justify-between px-1.5 pb-1.5">
                    <button type="button" className="group grid size-11 shrink-0 place-items-center rounded-full text-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onClick={() => materialInput.current?.click()} disabled={isLoading || isUploading} aria-label={isUploading ? '上传中…' : '上传素材'} title={isUploading ? '上传中…' : '上传素材'}>
                      <span className="grid size-8 place-items-center rounded-full transition-colors group-hover:bg-white/[.1] group-hover:text-white">
                        {isUploading ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Upload size={17} aria-hidden="true" />}
                      </span>
                    </button>
                    <AgentGenerationPicker settings={generation.settings} onChange={generation.setSettings} imageConfig={generation.imageConfig} videoConfig={generation.videoConfig}
                      loading={generation.loading} disabled={isLoading} error={generation.error} onRetry={generation.retry} />
                    <div className="ml-auto flex min-w-0 items-center">
                      {chatModel ? (
                        <span className="min-w-0 px-1 text-[14px] leading-4 text-secondary [overflow-wrap:anywhere]" title={`当前对话模型：${chatModel}`}>
                          <span className="sr-only">当前对话模型：</span>{chatModel}
                        </span>
                      ) : null}
                      <button type={isLoading ? 'button' : 'submit'} onClick={isLoading ? onStop : undefined} className="group grid size-11 shrink-0 cursor-pointer place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40" disabled={!isLoading && (isUploading || !generation.ready || (!prompt.trim() && !attachments.length))} aria-label={isLoading ? '停止执行' : '发送'} title={isLoading ? '停止执行' : '发送'}>
                        <span className="grid size-8 place-items-center rounded-full bg-[#eceeef] text-[#171819] transition-colors group-hover:bg-white">
                          {isLoading ? <Square size={13} strokeWidth={0} fill="currentColor" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                        </span>
                      </button>
                    </div>
                  </div>
                }
              />
              {uploadError ? <p role="alert" className="mt-2 text-[14px] leading-5 text-red-200">{uploadError}</p> : null}
              {generation.error ? <p role="status" className="mt-2 text-[14px] text-secondary">{generation.error}<button type="button" className="ml-2 underline underline-offset-2" onClick={generation.retry}>重新读取</button></p> : null}
            </form>
          </div>
        </aside>
      ) : null}
    </>
  );
}
