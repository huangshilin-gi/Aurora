'use client';

import { useEffect, useRef } from 'react';
import { Bot, ChevronRight, LoaderCircle, Minus, Send, Upload } from 'lucide-react';
import type { AgentAttachment, AgentMessage, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { agentMaterialAccept } from '@/features/agent/materials';
import { getAgentOutputNodeId, getAgentTaskStatus } from '@/features/agent/workflows';
import { getImageNodeConfig } from '@/features/image-generation/workflow';
import { PromptReferenceEditor, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { AgentMaterialList } from './AgentMaterialList';
import { AgentWorkflowCard } from './AgentWorkflowCard';
import { AgentGenerationPicker } from './AgentGenerationPicker';
import type { useAgentGenerationSettings } from '@/features/agent/use-agent-generation-settings';

const suggestions = ['帮我搭建一个文生图流程', '帮我搭建一个文生视频流程', '根据参考视频复刻人物动作'];

export function AgentPanel({
  isOpen, messages, prompt, isLoading, onPromptChange, onSend, onToggle,
  attachments, isUploading, uploadError, onUpload, onRemoveAttachment,
  imageCandidates, nodes, edges, onConfirmWorkflow, onCancelWorkflow, onFocusWorkflow,
  generation,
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
  onConfirmWorkflow: (id: string) => void;
  onCancelWorkflow: (id: string) => void;
  onFocusWorkflow: (id: string) => void;
  generation: ReturnType<typeof useAgentGenerationSettings>;
}) {
  const materialInput = useRef<HTMLInputElement>(null);
  const conversation = useRef<HTMLDivElement>(null);
  const conversationContent = useRef<HTMLDivElement>(null);
  const followConversation = useRef(true);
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
  }, [isOpen]);
  const send = () => { followConversation.current = true; onSend(); };
  if (!isOpen) {
    return <button data-canvas-overlay="right" className="absolute right-[18px] top-[18px] z-20 grid h-[54px] w-[54px] place-items-center rounded-[17px] border border-white/20 bg-panel/85 text-[#e5e7eb] backdrop-blur-2xl transition hover:bg-white/[.08] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white max-[760px]:right-[10px] max-[760px]:top-[10px] max-[760px]:h-11 max-[760px]:w-11" onClick={onToggle} aria-label="打开 Agent" title="打开 Agent"><Bot size={21} /></button>;
  }

  return (
    <aside data-canvas-overlay="right" className="absolute inset-y-[18px] right-[18px] z-20 flex w-[382px] flex-col rounded-[22px] border border-white/[.14] bg-panel/85 backdrop-blur-2xl max-[760px]:inset-y-2 max-[760px]:left-[74px] max-[760px]:right-2 max-[760px]:top-[68px] max-[760px]:bottom-2 max-[760px]:w-auto" aria-label="Canvas Agent">
      <header className="flex h-9 shrink-0 items-center justify-end px-2">
        <button className="grid size-8 place-items-center rounded-[10px] text-muted transition-colors hover:bg-white/[.07] hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white" onClick={onToggle} aria-label="收起 Agent" title="收起 Agent"><Minus size={17} /></button>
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
              <div className={`min-w-0 max-w-[92%] rounded-xl border px-2.5 py-2 text-[11px] leading-[1.65] ${message.attachments?.length ? 'w-[92%]' : ''} ${message.role === 'user' ? 'border-white/20 bg-white/[.08] text-[#f0f1f2]' : 'border-line bg-white/[.045] text-secondary'}`}>
                {message.attachments?.length ? <div className="mb-2"><AgentMaterialList attachments={message.attachments} /></div> : null}
                <div className="whitespace-pre-wrap break-words">{message.text || (isLoading && index === messages.length - 1 ? '正在解析需求与素材引用…' : '')}</div>
              </div>
              {displayTask && status ? <AgentWorkflowCard task={displayTask} status={status} resultCount={taskNode?.data.generatedImages?.length ?? (taskNode?.data.media?.kind === 'image' ? 1 : undefined)} error={task?.kind === 'video' ? taskNode?.data.videoError : taskNode?.data.imageError} stage={task?.kind === 'video' ? nodes.find((node) => node.id === task.motionNodeId && node.data.motionCaptureStatus === 'processing')?.data.motionCaptureStage || taskNode?.data.videoGenerationStage : undefined} disabled={isLoading || isUploading} onConfirm={() => onConfirmWorkflow(displayTask.id)} onCancel={() => onCancelWorkflow(displayTask.id)} onFocus={() => onFocusWorkflow(displayTask.id)} /> : null}
            </div>
            );
          })}
        </div>
        {messages.length <= 1 ? <div className="mt-4 grid gap-2" aria-label="建议提问">
          {suggestions.map((suggestion) => (
            <button key={suggestion} className="flex items-center justify-between rounded-[10px] border border-line bg-white/[.03] px-3 py-[10px] text-left text-[11px] text-secondary transition-colors hover:border-line-strong hover:bg-white/[.07] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white" onClick={() => {
              generation.setSettings((current) => ({ ...current, kind: suggestion.includes('视频') ? 'video' : 'image' }));
              onPromptChange(suggestion);
            }}>
              {suggestion}<ChevronRight size={13} />
            </button>
          ))}
        </div> : null}
        </div>
      </div>
      <form className="shrink-0 border-t border-line p-2.5" onSubmit={(event) => { event.preventDefault(); if (!isUploading && generation.ready) send(); }}>
        <input ref={materialInput} type="file" accept={agentMaterialAccept} multiple hidden aria-label="选择 Agent 素材" onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          if (files.length) onUpload(files);
        }} />
        {attachments.length ? <div className="mb-3 max-h-[min(9rem,22dvh)] overflow-y-auto overscroll-contain p-0.5 [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"><AgentMaterialList attachments={attachments} onRemove={onRemoveAttachment} disabled={isLoading || isUploading} /></div> : null}
        <PromptReferenceEditor value={prompt} candidates={imageCandidates} onChange={onPromptChange} menuPlacement="top" ariaLabel="发送给 Agent" placeholder="描述创作需求，输入 @ 引用素材…" emptyHint="当前画布没有匹配的可用素材" onSubmit={() => { if (!isUploading && generation.ready) send(); }}
          footer={
            <div className="flex items-center justify-between px-1.5 pb-1.5">
              <button type="button" className="group grid size-11 shrink-0 place-items-center rounded-full text-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-50" onClick={() => materialInput.current?.click()} disabled={isLoading || isUploading} aria-label={isUploading ? '上传中…' : '上传素材'} title={isUploading ? '上传中…' : '上传素材'}>
                <span className="grid size-8 place-items-center rounded-full transition-colors group-hover:bg-white/[.1] group-hover:text-white">
                  {isUploading ? <LoaderCircle size={17} className="animate-spin" aria-hidden="true" /> : <Upload size={17} aria-hidden="true" />}
                </span>
              </button>
              <AgentGenerationPicker settings={generation.settings} onChange={generation.setSettings} imageConfig={generation.imageConfig} videoConfig={generation.videoConfig}
                loading={generation.loading} disabled={isLoading} error={generation.error} onRetry={generation.retry} />
              <button type="submit" className="group ml-auto grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-not-allowed disabled:opacity-40" disabled={isLoading || isUploading || !generation.ready || (!prompt.trim() && !attachments.length)} aria-label={isLoading ? '编排中…' : '发送'} title={isLoading ? '编排中…' : '发送'}>
                <span className="grid size-8 place-items-center rounded-full bg-[#eceeef] text-[#171819] transition-colors group-hover:bg-white">
                  {isLoading ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
                </span>
              </button>
            </div>
          } />
        {uploadError ? <p role="alert" className="mt-2 text-xs leading-5 text-red-200">{uploadError}</p> : null}
        {generation.error ? <p role="status" className="mt-2 text-[11px] text-secondary">{generation.error}<button type="button" className="ml-2 underline underline-offset-2" onClick={generation.retry}>重新读取</button></p> : null}
      </form>
    </aside>
  );
}
