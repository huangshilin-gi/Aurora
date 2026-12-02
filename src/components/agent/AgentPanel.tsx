'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Circle, CircleAlert, Clock3, LoaderCircle, MessageSquarePlus, Minus, Send, Upload } from 'lucide-react';
import { Iconfont } from '@/components/Iconfont';
import { GenerationPointsCost } from '@/components/GenerationPointsCost';
import { getImagePointsCost, getVideoPointsCost } from '@/features/points/pricing';
import type { AgentAttachment, AgentImageSetProposal, AgentMessage, AgentSession, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { agentMaterialAccept } from '@/features/agent/materials';
import { getAgentOutputNodeId, getAgentTaskStatus } from '@/features/agent/workflows';
import { getImageNodeConfig } from '@/features/image-generation/workflow';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { PromptReferenceEditor, PromptReferenceText, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { AgentMaterialList, AgentMaterialTags } from './AgentMaterialList';
import { AgentWorkflowCard } from './AgentWorkflowCard';
import { AgentGenerationPicker } from './AgentGenerationPicker';
import type { useAgentGenerationSettings } from '@/features/agent/use-agent-generation-settings';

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
    const proposal = workflow && message.role === 'assistant' && !message.workflows?.length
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

function SkillCallout({ callout }: { callout: NonNullable<AgentMessage['skillCallout']> }) {
  return (
    <div data-agent-skill-callout className="flex min-h-8 w-full max-w-full items-center gap-2 text-[14px] font-medium text-secondary" role="status">
      <Iconfont name="icon-yushewenti4" size={15} className="shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">使用技能：{callout.name}</span>
      {callout.status === 'running' ? <LoaderCircle size={15} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
        : callout.status === 'failed' ? <CircleAlert size={15} className="shrink-0 text-red-300" aria-hidden="true" /> : null}
      {callout.status === 'running' ? <span className="sr-only">正在执行</span>
        : callout.status === 'failed' ? <span className="sr-only">执行失败</span> : null}
    </div>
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

function ImageSetWorkflowGroup({ tasks, nodes, edges, onFocus }: {
  tasks: NonNullable<AgentMessage['workflows']>;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  onFocus: (taskId: string) => void;
}) {
  const entries = tasks.map((task) => ({
    task,
    node: nodes.find((node) => node.id === getAgentOutputNodeId(task)),
    status: getAgentTaskStatus(task, nodes, edges),
  }));
  const generating = entries.filter((entry) => entry.status === 'generating').length;
  const ready = entries.filter((entry) => entry.status === 'ready').length;
  const succeeded = entries.filter((entry) => entry.status === 'succeeded').length;
  const failed = entries.filter((entry) => entry.status === 'failed' || entry.status === 'stale').length;
  const stopped = entries.length - generating - ready - succeeded - failed;
  const complete = succeeded === tasks.length;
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
        <p className="px-1 py-2.5 text-[14px] text-secondary">{succeeded} / {tasks.length} 张完成{generating ? ` · ${generating} 张生成中` : ''}{failed ? ` · ${failed} 张失败` : ''}{stopped ? ` · ${stopped} 张已停止` : ''}</p>
        <ol className="grid">
          {entries.map(({ task, node, status }) => (
            <li key={task.id} className="relative min-w-0">
              <details className="group/item text-[14px] text-secondary">
                <summary title={task.plan.title} className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-1 pr-12 focus-visible:outline-2 focus-visible:outline-white [&::-webkit-details-marker]:hidden">
                  {status === 'succeeded' ? <Check size={14} className="shrink-0" aria-hidden="true" />
                    : status === 'failed' || status === 'stale' ? <CircleAlert size={14} className="shrink-0 text-red-300" aria-hidden="true" />
                    : status === 'generating' ? <LoaderCircle size={14} className="shrink-0 motion-safe:animate-spin" aria-hidden="true" />
                    : status === 'ready' ? <Clock3 size={14} className="shrink-0" aria-hidden="true" />
                    : <Circle size={14} className="shrink-0" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate group-open/item:whitespace-normal group-open/item:[overflow-wrap:anywhere]">{task.plan.title}</span>
                  <span className="sr-only">{imageTaskStatusLabels[status]}，查看提示词与生成设置</span>
                  <ChevronRight size={13} className="shrink-0 motion-safe:transition-transform group-open/item:rotate-90" aria-hidden="true" />
                </summary>
                <div className="px-6 pb-3">
                  <p className="text-muted">{imageTaskStatusLabels[status]} · {task.plan.model} · {task.kind === 'video' ? `${task.plan.resolution} / ${task.plan.aspectRatio} / ${task.plan.duration}s` : `${task.plan.size} / ${task.plan.aspectRatio}`}</p>
                  <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">{node?.data.body || task.plan.prompt}</p>
                </div>
              </details>
              {node ? (
                <button type="button" className="absolute right-0 top-0 grid size-11 place-items-center rounded-md text-[#323338] transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-white"
                  onClick={() => onFocus(task.id)} aria-label={`查看画布节点 ${task.plan.title}`} title="查看画布节点">
                  <Iconfont name="icon-dingwei" size={14} />
                </button>
              ) : null}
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
          <section aria-label="套图方案">
            <h4 className="font-semibold text-ink">套图方案（共 {proposal.items.length} 张）</h4>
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

export function AgentPanel({
  isOpen, messages, prompt, isLoading, onPromptChange, onSend, onToggle,
  attachments, isUploading, uploadError, onUpload, onRemoveAttachment,
  imageCandidates, nodes, edges, onFocusWorkflow,
  generation, sessions, draftSession, activeSessionId, onSelectSession, onNewSession,
}: {
  isOpen: boolean;
  messages: AgentMessage[];
  prompt: string;
  isLoading: boolean;
  onPromptChange: (value: string) => void;
  onSend: () => void;
  onToggle: () => void;
  attachments: AgentAttachment[];
  isUploading: boolean;
  uploadError: string;
  onUpload: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  imageCandidates: PromptReferenceCandidate[];
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  onFocusWorkflow: (id: string) => void;
  generation: ReturnType<typeof useAgentGenerationSettings>;
  sessions: AgentSession[];
  draftSession: AgentSession | null;
  activeSessionId: string;
  onSelectSession: (id: string) => void;
  onNewSession: () => void;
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
  const send = () => { followConversation.current = true; onSend(); };
  const { selection } = generation;
  const points = selection.kind === 'image' ? getImagePointsCost(selection.model, selection.count) : getVideoPointsCost(selection.model);

  return (
    <>
      <button ref={trigger} type="button" data-canvas-assistant-trigger aria-expanded={isOpen} aria-controls={panelPresent ? panelId : undefined} onClick={onToggle}
        className={`absolute right-[18px] bottom-5 z-20 flex h-[34px] w-[100px] cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-linear-to-r from-white to-[#c4b5fd] text-[14px] font-semibold text-[#241e34] transition-[filter] hover:brightness-105 active:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none max-[760px]:right-2 max-[760px]:bottom-3 ${isOpen ? 'invisible' : ''}`}>
        <Iconfont name="icon-ait_aizhushou" size={20} className="text-[#6d28d9]" />
        <span>AI助手</span>
      </button>
      {panelPresent ? (
        <aside id={panelId} data-canvas-overlay={isOpen ? 'right' : undefined} inert={!isOpen}
          className="pointer-events-none absolute inset-y-[var(--canvas-edge-gap)] right-[var(--canvas-edge-gap)] z-20 w-[var(--canvas-agent-width)]" aria-label="AI助手">
          <div ref={panel} className={`flex h-full min-h-0 flex-col rounded-[22px] border border-white/[.14] bg-panel/85 backdrop-blur-2xl ${isOpen ? 'pointer-events-auto' : ''}`}>
            <header className="flex h-[58px] shrink-0 items-center justify-between gap-3 border-b border-white/[.06] px-3">
              <div ref={sessionSelector} className="relative min-w-0 flex-1">
                <button ref={sessionTrigger} type="button" aria-expanded={sessionMenuOpen} aria-controls={sessionMenuId} aria-haspopup="true"
                  onClick={() => setSessionMenuOpen((open) => !open)} disabled={isLoading}
                  className="flex h-10 w-full min-w-0 items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[14px] font-medium text-ink transition-colors hover:bg-white/[.06] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60">
                  <span className="min-w-0 flex-1 truncate" title={activeTitle}>{activeTitle}</span>
                  <ChevronDown size={17} className={`shrink-0 text-secondary transition-transform ${sessionMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {sessionMenuOpen ? <div id={sessionMenuId} role="group" aria-label="Agent 会话" className="absolute left-0 top-[calc(100%+6px)] z-50 max-h-[min(45vh,320px)] w-full min-w-[220px] overflow-y-auto rounded-[12px] bg-[#242424] p-1.5 shadow-[0_16px_40px_rgba(0,0,0,.48)] [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]">
                  {sessions.map((session) => <button key={session.id} type="button" aria-current={session.id === activeSessionId ? 'true' : undefined}
                    onClick={() => { onSelectSession(session.id); setSessionMenuOpen(false); }}
                    className={`flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 text-left text-[14px] transition-colors hover:bg-white/[.08] focus-visible:outline-2 focus-visible:outline-white ${session.id === activeSessionId ? 'bg-white/[.09]' : ''}`}>
                    <span className="min-w-0 flex-1 truncate" title={getSessionTitle(session)}>{getSessionTitle(session)}</span>
                    {session.id === activeSessionId ? <Check size={18} className="shrink-0 text-ink" aria-hidden="true" /> : null}
                  </button>)}
                </div> : null}
              </div>
              <button type="button" className="grid size-10 shrink-0 place-items-center rounded-[9px] text-secondary transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onClick={onNewSession} disabled={isLoading || sessions.length >= 20 || Boolean(draftSession && (prompt.trim() || attachments.length))} aria-label="新建会话" title={draftSession && (prompt.trim() || attachments.length) ? '先发送问题或素材以创建会话' : '新建会话'}>
                <MessageSquarePlus size={21} aria-hidden="true" />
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
                  const tasks = message.workflows;
                  const messageText = getVisibleMessageText(message);
                  const materialTags = message.role === 'user' ? getMessageMaterialTags(message, imageCandidates) : [];
                  const task = message.workflow;
                  const taskNode = task ? nodes.find((node) => node.id === getAgentOutputNodeId(task)) : undefined;
                  const status = task ? getAgentTaskStatus(task, nodes, edges) : undefined;
                  const displayTask = task && task.kind !== 'video' && taskNode && status === 'succeeded' ? { ...task, plan: { ...task.plan, ...getImageNodeConfig(taskNode, nodes, edges) } } : task;
                  const waiting = isLoading && index === visibleMessages.length - 1 && !message.skillCallout;
                  return (
                  <div className={`flex w-full min-w-0 flex-col gap-2 ${message.role === 'user' ? 'items-end' : 'items-stretch'}`} key={message.id ?? `${message.role}-${index}`}>
                    {message.skillCallout ? <SkillCallout callout={message.skillCallout} /> : null}
                    {!tasks?.length && !message.imageSetProposal && (messageText || materialTags.length || waiting) ? <div data-agent-message-text className={`min-w-0 max-w-[92%] text-[14px] leading-[1.65] ${message.role === 'user' ? 'rounded-xl bg-white/[.08] px-2.5 py-2 text-[#f0f1f2]' : 'text-secondary'}`}>
                      {materialTags.length ? <div className="mb-1.5"><AgentMaterialTags attachments={materialTags} /></div> : null}
                      <div className="whitespace-pre-wrap break-words"><PromptReferenceText value={messageText || (waiting ? '正在解析需求与素材引用…' : '')} candidates={imageCandidates} largeText /></div>
                    </div> : null}
                    {message.imageSetProposal ? <ImageSetProposalCard proposal={message.imageSetProposal} /> : null}
                    {tasks?.length ? <ImageSetWorkflowGroup tasks={tasks} nodes={nodes} edges={edges} onFocus={onFocusWorkflow} />
                      : displayTask && status ? <AgentWorkflowCard task={displayTask} status={status} resultCount={taskNode?.data.generatedImages?.length ?? (taskNode?.data.media?.kind === 'image' ? 1 : undefined)} error={task?.kind === 'video' ? taskNode?.data.videoError : taskNode?.data.imageError} stage={task?.kind === 'video' ? nodes.find((node) => node.id === task.motionNodeId && node.data.motionCaptureStatus === 'processing')?.data.motionCaptureStage || taskNode?.data.videoGenerationStage : undefined} onFocus={() => onFocusWorkflow(displayTask.id)} /> : null}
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
            <form className="shrink-0 p-2.5" onSubmit={(event) => { event.preventDefault(); if (!isUploading && generation.ready) send(); }}>
              <input ref={materialInput} type="file" accept={agentMaterialAccept} multiple hidden aria-label="选择 Agent 素材" onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                if (files.length) onUpload(files);
              }} />
              {attachments.length ? <div className="mb-3 max-h-[min(9rem,22dvh)] overflow-y-auto overscroll-contain p-0.5 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"><AgentMaterialList attachments={attachments} onRemove={onRemoveAttachment} disabled={isLoading || isUploading} /></div> : null}
              <PromptReferenceEditor value={prompt} candidates={imageCandidates} textNodes={textNodes} onChange={onPromptChange} menuPlacement="top" largeText
                ariaLabel="发送给 AI助手" placeholder="描述创作需求，输入 @ 引用素材…" emptyHint="当前画布没有匹配的可用素材"
                onSubmit={() => { if (!isUploading && generation.ready) send(); }}
                footer={
                  <div className="flex items-center justify-between px-1.5 pb-1.5">
                    <button type="button" className="group grid size-11 shrink-0 place-items-center rounded-full text-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onClick={() => materialInput.current?.click()} disabled={isLoading || isUploading} aria-label={isUploading ? '上传中…' : '上传素材'} title={isUploading ? '上传中…' : '上传素材'}>
                      <span className="grid size-8 place-items-center rounded-full transition-colors group-hover:bg-white/[.1] group-hover:text-white">
                        {isUploading ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Upload size={17} aria-hidden="true" />}
                      </span>
                    </button>
                    <AgentGenerationPicker settings={generation.settings} onChange={generation.setSettings} imageConfig={generation.imageConfig} videoConfig={generation.videoConfig}
                      loading={generation.loading} disabled={isLoading} error={generation.error} onRetry={generation.retry} />
                    <div className="ml-auto flex shrink-0 items-center">
                      <GenerationPointsCost points={points} largeText />
                      <button type="submit" className="group grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40" disabled={isLoading || isUploading || !generation.ready || (!prompt.trim() && !attachments.length)} aria-label={isLoading ? '编排中…' : '发送'} title={isLoading ? '编排中…' : '发送'}>
                        <span className="grid size-8 place-items-center rounded-full bg-[#eceeef] text-[#171819] transition-colors group-hover:bg-white">
                          {isLoading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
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
