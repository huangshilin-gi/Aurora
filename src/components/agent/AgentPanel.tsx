'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, LoaderCircle, MessageSquarePlus, Minus, Send, Upload } from 'lucide-react';
import { Iconfont } from '@/components/Iconfont';
import { GenerationPointsCost } from '@/components/GenerationPointsCost';
import { getImagePointsCost, getVideoPointsCost } from '@/features/points/pricing';
import type { AgentAttachment, AgentMessage, AgentSession, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { agentMaterialAccept } from '@/features/agent/materials';
import { getAgentOutputNodeId, getAgentTaskStatus } from '@/features/agent/workflows';
import { getImageNodeConfig } from '@/features/image-generation/workflow';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { PromptReferenceEditor, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { AgentMaterialList } from './AgentMaterialList';
import { AgentWorkflowCard } from './AgentWorkflowCard';
import { AgentGenerationPicker } from './AgentGenerationPicker';
import type { useAgentGenerationSettings } from '@/features/agent/use-agent-generation-settings';

const suggestions = ['帮我搭建一个文生图流程', '帮我搭建一个文生视频流程', '根据参考视频复刻人物动作'];

function getSessionTitle(session: AgentSession) {
  const firstTask = session.messages.find((message) => message.workflow)?.workflow;
  const hasUserQuestion = session.messages.some((message) => message.role === 'user');
  return firstTask?.plan.title.trim() || (session.title === '默认会话' || !hasUserQuestion ? '新会话' : session.title || '新会话');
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
                  className="flex h-10 w-full min-w-0 items-center justify-between gap-3 rounded-[10px] px-3 text-left text-[15px] font-medium text-ink transition-colors hover:bg-white/[.06] focus-visible:outline-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60">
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
            <div ref={conversation} className="min-h-0 flex-1 overflow-auto px-3 pb-3 pt-1 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"
              onScroll={() => { const el = conversation.current; if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 64) followConversation.current = true; }}
              onWheel={(event) => { if (event.deltaY < 0) followConversation.current = false; }}
              onPointerDown={() => { followConversation.current = false; }}
              onTouchStart={() => { followConversation.current = false; }}
              onKeyDown={(event) => { if (['PageUp', 'Home', 'ArrowUp'].includes(event.key)) followConversation.current = false; }}
              aria-live="polite" aria-busy={isLoading}>
              <div ref={conversationContent}>
              <div className="grid gap-[10px]">
                {messages.map((message, index) => {
                  const task = message.workflow;
                  const taskNode = task ? nodes.find((node) => node.id === getAgentOutputNodeId(task)) : undefined;
                  const status = task ? getAgentTaskStatus(task, nodes, edges) : undefined;
                  const displayTask = task && task.kind !== 'video' && taskNode && status === 'succeeded' ? { ...task, plan: { ...task.plan, ...getImageNodeConfig(taskNode, nodes, edges) } } : task;
                  return (
                  <div className={`flex flex-col gap-2 ${message.role === 'user' ? 'items-end' : 'items-start'}`} key={message.id ?? `${message.role}-${index}`}>
                    <div className={`min-w-0 max-w-[92%] rounded-xl px-2.5 py-2 text-[11px] leading-[1.65] ${message.attachments?.length ? 'w-[92%]' : ''} ${message.role === 'user' ? 'bg-white/[.08] text-[#f0f1f2]' : 'bg-white/[.045] text-secondary'}`}>
                      {message.attachments?.length ? <div className="mb-2"><AgentMaterialList attachments={message.attachments} /></div> : null}
                      <div className="whitespace-pre-wrap break-words">{message.text || (isLoading && index === messages.length - 1 ? '正在解析需求与素材引用…' : '')}</div>
                    </div>
                    {displayTask && status ? <AgentWorkflowCard task={displayTask} status={status} resultCount={taskNode?.data.generatedImages?.length ?? (taskNode?.data.media?.kind === 'image' ? 1 : undefined)} error={task?.kind === 'video' ? taskNode?.data.videoError : taskNode?.data.imageError} stage={task?.kind === 'video' ? nodes.find((node) => node.id === task.motionNodeId && node.data.motionCaptureStatus === 'processing')?.data.motionCaptureStage || taskNode?.data.videoGenerationStage : undefined} onFocus={() => onFocusWorkflow(displayTask.id)} /> : null}
                  </div>
                  );
                })}
              </div>
              {messages.length <= 1 ? <div className="mt-4 grid gap-2" aria-label="建议提问">
                {suggestions.map((suggestion) => (
                  <button key={suggestion} className="flex items-center justify-between rounded-[10px] bg-white/[.03] px-3 py-[10px] text-left text-[11px] text-secondary transition-colors hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" onClick={() => {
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
              <PromptReferenceEditor value={prompt} candidates={imageCandidates} textNodes={textNodes} onChange={onPromptChange} menuPlacement="top"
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
                      <GenerationPointsCost points={points} />
                      <button type="submit" className="group grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40" disabled={isLoading || isUploading || !generation.ready || (!prompt.trim() && !attachments.length)} aria-label={isLoading ? '编排中…' : '发送'} title={isLoading ? '编排中…' : '发送'}>
                        <span className="grid size-8 place-items-center rounded-full bg-[#eceeef] text-[#171819] transition-colors group-hover:bg-white">
                          {isLoading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                        </span>
                      </button>
                    </div>
                  </div>
                }
              />
              {uploadError ? <p role="alert" className="mt-2 text-xs leading-5 text-red-200">{uploadError}</p> : null}
              {generation.error ? <p role="status" className="mt-2 text-[11px] text-secondary">{generation.error}<button type="button" className="ml-2 underline underline-offset-2" onClick={generation.retry}>重新读取</button></p> : null}
            </form>
          </div>
        </aside>
      ) : null}
    </>
  );
}
