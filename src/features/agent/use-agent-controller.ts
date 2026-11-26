'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { AgentAttachment, AgentPlan, AgentMessage, AgentWorkflowTask, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { getImageNodeConfig, imageWorkflowSignature, runImageNodeGeneration } from '@/features/image-generation/workflow';
import { buildAgentImageWorkflow, buildAgentVideoWorkflow, getAgentOutputNodeId, getAgentTaskStatus } from './workflows';
import type { AgentImageAsset } from './images';
import { parseImagePlan, type AgentPlanningContext } from './plans';
import { isVideoPlan, parseVideoPlan } from './video-plans';
import { getVideoNodeConfig } from '@/features/video-generation/workflow';
import { runAgentVideoWorkflow } from './video-execution';
import type { AgentGenerationSelection } from './generation-settings';

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

export function useAgentController({ flow, messages, setMessages, prompt, setPrompt, images, attachments, isUploading,
  clearAttachments, saveHistory, onBeforeBuild, flush, focusNodes, generation, generationReady,
}: {
  flow: ReactFlowInstance<WorkflowNode, WorkflowEdge>;
  messages: AgentMessage[];
  setMessages: Dispatch<SetStateAction<AgentMessage[]>>;
  prompt: string;
  setPrompt: (value: string) => void;
  images: AgentImageAsset[];
  attachments: AgentAttachment[];
  isUploading: boolean;
  generation: AgentGenerationSelection;
  generationReady: boolean;
  clearAttachments: () => void;
  saveHistory: () => void;
  onBeforeBuild: () => void;
  flush: () => Promise<boolean>;
  focusNodes: (nodes: WorkflowNode[]) => void;
}) {
  const [isLoading, setLoading] = useState(false);
  const sending = useRef(false);
  const requestController = useRef<AbortController | null>(null);
  const confirming = useRef(new Set<string>());
  const operations = useRef(new Set<AbortController>());
  const currentImages = useRef(images);
  useEffect(() => { currentImages.current = images; }, [images]);
  useEffect(() => () => { requestController.current?.abort(); operations.current.forEach((controller) => controller.abort()); }, []);

  const updateTask = (id: string, update: Partial<Pick<AgentWorkflowTask, 'status' | 'error'>>) => setMessages((items) => items.map((message) => (
    message.workflow?.id === id ? { ...message, workflow: { ...message.workflow, ...update } } : message
  )));

  const send = async () => {
    const text = prompt.trim() || (attachments.length ? '请根据这些素材帮我准备一个生成流程。' : '');
    if (!text || sending.current || isUploading || !generationReady) return;
    sending.current = true;
    setLoading(true);
    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    requestController.current = controller;
    const user: AgentMessage = { id: crypto.randomUUID(), role: 'user', text, ...(attachments.length ? { attachments } : {}) };
    const history = [...messages.filter((message) => message.text.trim()).slice(-39), user];
    setMessages((items) => [...items, user, { id: assistantId, role: 'assistant', text: '' }]);
    setPrompt('');
    clearAttachments();
    let assistantText = '';
    let plan: AgentPlan | null = null;
    let videoProvider = 'xcmapi';
    let completed = false;
    const updateAssistant = (text: string, task?: AgentWorkflowTask) => {
      assistantText = text;
      setMessages((items) => items.map((message) => message.id === assistantId ? { ...message, text, ...(task ? { workflow: task } : {}) } : message));
    };
    try {
      const available = images.filter((image) => image.canReference);
      const previousTask = [...messages].reverse().find((message) => message.workflow)?.workflow;
      const previousNode = previousTask ? flow.getNodes().find((node) => node.id === getAgentOutputNodeId(previousTask)) : undefined;
      let previousPlan = previousTask?.plan;
      if (previousTask && previousNode) {
        if (previousTask.kind === 'video') {
          const motion = flow.getNodes().find((node) => node.id === previousTask.motionNodeId);
          const restored = previousNode.data.body.replace(/@([\p{L}\p{N}_-]{1,32})/gu, (token, name: string) =>
            motion?.data.referenceName?.toLocaleLowerCase() === name.toLocaleLowerCase() && previousTask.plan.sourceVideoName ? `@${previousTask.plan.sourceVideoName}` : token);
          const config = getVideoNodeConfig(previousNode);
          previousPlan = { ...previousTask.plan, model: config.model, resolution: config.resolution, duration: config.duration,
            aspectRatio: config.aspectRatio, prompt: restored, referenceNames: extractMentionedReferenceNames(restored) };
        } else {
          const config = getImageNodeConfig(previousNode, flow.getNodes(), flow.getEdges());
          previousPlan = { ...previousTask.plan, ...config, referenceNames: extractMentionedReferenceNames(config.prompt) };
        }
      }
      const metadata = (kind: string) => available.filter((asset) => asset.mediaKind === kind).map(({ referenceName, fileName, durationSeconds }) => ({ referenceName, fileName, ...(durationSeconds ? { durationSeconds } : {}) }));
      const canvas: AgentPlanningContext = { images: metadata('image'), videos: metadata('video'), audios: metadata('audio'), previousPlan, generation };
      if (available.length > 500) throw new Error('当前素材数量超过 500 个，请拆分画布后再编排。');
      const required = extractMentionedReferenceNames(text);
      if (required.some((name) => !available.some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
        throw new Error('有 @ 素材不可用，请重新选择当前画布中的有效素材。');
      }
      const response = await fetch('/api/agent/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history.map(({ role, text: content, attachments }) => ({ role, content, attachments })), canvas, generation }), signal: controller.signal });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || '对话请求失败，请稍后重试。');
      }
      if (!response.body) throw new Error('浏览器无法读取流式回复。');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const consume = (frame: string) => {
        const lines = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
        if (!lines.length) return;
        const event = JSON.parse(lines.join('\n')) as { type?: string; token?: string; error?: string; plan?: AgentPlan; videoProvider?: string };
        if (event.type === 'token' && typeof event.token === 'string') updateAssistant(assistantText + event.token);
        if (event.type === 'error') throw new Error(event.error || '流程规划失败，未修改画布。');
        if (event.type === 'workflow') {
          if (plan) throw new Error('收到重复的流程方案，未修改画布。');
          // The server enforces its model allowlist; the client also checks aliases, options and structure.
          plan = event.plan && isVideoPlan(event.plan)
            ? parseVideoPlan(event.plan, canvas, event.plan.model, required)
            : parseImagePlan(event.plan, canvas, typeof event.plan?.model === 'string' ? [event.plan.model] : [], required);
          if (typeof event.videoProvider === 'string') videoProvider = event.videoProvider;
          if (!plan) throw new Error('流程中的素材引用或参数无效，未修改画布。');
          const specifications = generation.kind === 'image' ? ['model', 'aspectRatio', 'size', 'count'] as const : ['model', 'aspectRatio', 'resolution', 'duration'] as const;
          if ((isVideoPlan(plan) ? 'video' : 'image') !== generation.kind || specifications.some((key) =>
            (plan as unknown as Record<string, unknown>)[key] !== (generation as unknown as Record<string, unknown>)[key])) {
            throw new Error('流程规格与本轮选择不一致，请重新发送。');
          }
        }
        if (event.type === 'done') completed = true;
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');
          let boundary = buffer.indexOf('\n\n');
          while (boundary >= 0) { consume(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2); boundary = buffer.indexOf('\n\n'); }
          if (done) { if (buffer.trim()) consume(buffer); break; }
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (!completed) throw new Error('回复连接已中断，未修改画布。请重新发送。');
      if (controller.signal.aborted) return;
      if (plan) {
        const preparedPlan = plan as AgentPlan;
        updateAssistant(assistantText || preparedPlan.summary);
        // Show the explanation before the new nodes appear. This never starts image generation.
        await nextFrame();
        if (controller.signal.aborted) return;
        const currentNodes = flow.getNodes();
        const currentEdges = flow.getEdges();
        const version = messages.filter((message) => message.workflow).length + 1;
        const built = isVideoPlan(preparedPlan)
          ? buildAgentVideoWorkflow(preparedPlan, currentImages.current, currentNodes, currentEdges, version, videoProvider)
          : buildAgentImageWorkflow(preparedPlan, currentImages.current.filter((asset) => asset.mediaKind === 'image'), currentNodes, currentEdges, version);
        saveHistory();
        onBeforeBuild();
        flow.setNodes([...currentNodes.map((node) => ({ ...node, selected: false, data: { ...node.data, configOpen: false } })), ...built.nodes]);
        flow.setEdges([...currentEdges, ...built.edges]);
        setMessages((items) => items.map((message) => {
          if (message.id === assistantId) return { ...message, text: assistantText, workflow: built.task };
          if (message.workflow?.status === 'ready' && getAgentTaskStatus(message.workflow, currentNodes, currentEdges) === 'ready') {
            return { ...message, workflow: { ...message.workflow, status: 'superseded' } };
          }
          return message;
        }));
        requestAnimationFrame(() => focusNodes(built.nodes));
      } else if (!assistantText) updateAssistant('模型没有返回方案，请重新描述你的需求。');
    } catch (cause) {
      if (!controller.signal.aborted) updateAssistant(`${assistantText ? `${assistantText}\n\n` : ''}${cause instanceof Error ? cause.message : '对话失败，请重试。'}`);
    } finally {
      if (requestController.current === controller) requestController.current = null;
      sending.current = false;
      setLoading(false);
    }
  };

  const confirm = async (id: string) => {
    const task = messages.find((message) => message.workflow?.id === id)?.workflow;
    if (!task || sending.current || confirming.current.has(id) || task.status !== 'ready') return;
    if (getAgentTaskStatus(task, flow.getNodes(), flow.getEdges()) !== 'ready') { updateTask(id, { status: 'stale' }); return; }
    confirming.current.add(id);
    updateTask(id, { status: 'generating', error: undefined });
    const operation = new AbortController();
    operations.current.add(operation);
    try {
      if (task.kind === 'video') {
        await runAgentVideoWorkflow(task, flow, { signal: operation.signal, flush: async () => { await nextFrame(); return flush(); } });
      } else await runImageNodeGeneration(task.imageNodeId, flow, { beforeSubmit: async () => {
        await nextFrame();
        if (!await flush()) throw new Error('画布尚未保存，未提交生图。请保存后在画布手动生成。');
        if (imageWorkflowSignature(task.imageNodeId, flow.getNodes(), flow.getEdges()) !== task.signature) {
          throw new Error('画布参数或参考图已变更，未提交生图。请在节点检查后手动生成。');
        }
      } });
      updateTask(id, { status: 'succeeded' });
    } catch (cause) {
      updateTask(id, { status: 'failed', error: cause instanceof Error ? cause.message : '生成失败，请到画布检查。' });
    } finally { confirming.current.delete(id); operations.current.delete(operation); }
  };

  const cancel = (id: string) => {
    const task = messages.find((message) => message.workflow?.id === id)?.workflow;
    if (task?.status === 'ready' && !confirming.current.has(id)) updateTask(id, { status: 'cancelled' });
  };

  return { isLoading, send, confirm, cancel };
}
