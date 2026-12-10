'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import type { AgentAttachment, AgentExecutionStep, AgentImageSetProposal, AgentMarketingVideoProposal, AgentPlan, AgentMessage, AgentProductProfile, AgentResultSummary, AgentWorkflowTask, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import type { AgentChatModelId } from '@/lib/agent-models';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';
import { getImageNodeConfig, imageWorkflowSignature } from '@/features/image-generation/workflow';
import { buildAgentImageRevision, buildAgentImageSetWorkflows, buildAgentImageWorkflow, buildAgentMotionCaptureWorkflow, buildAgentStoryboardWorkflow, buildAgentVideoWorkflow, getAgentOutputNodeId, getAgentTaskStatus } from './workflows';
import { collectAgentProductProfiles, imageAssetKey, type AgentImageAsset } from './images';
import { getImplicitlySelectedImageNames } from './selection';
import { isAgentMotionCapturePlan, isAgentStoryboardPlan, parseAgentMotionCapturePlan, parseAgentStoryboardPlan, parseImagePlan, type AgentPlanningContext } from './plans';
import { parsePendingMarketingVideoProposal } from './marketing-video-proposals';
import { closestImageAspectRatio } from './image-output-planner';
import { isVideoPlan, parseVideoPlan } from './video-plans';
import { getVideoNodeConfig } from '@/features/video-generation/workflow';
import { runAgentWorkflow } from './video-execution';
import type { AgentGenerationSelection, AgentVideoSelection } from './generation-settings';
import type { ImageAspectRatio } from '@/features/image-generation/types';

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const stoppedByUser = new DOMException('已停止执行。', 'AbortError');

function readImageAspectRatio(url: string): Promise<ImageAspectRatio | undefined> {
  if (typeof window === 'undefined') return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const image = new window.Image();
    let settled = false;
    const finish = (aspectRatio?: ImageAspectRatio) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      image.onload = null;
      image.onerror = null;
      resolve(aspectRatio);
    };
    const timeout = window.setTimeout(() => finish(), 4000);
    image.onload = () => finish(closestImageAspectRatio(image.naturalWidth, image.naturalHeight));
    image.onerror = () => finish();
    image.src = url;
    if (image.complete && image.naturalWidth) finish(closestImageAspectRatio(image.naturalWidth, image.naturalHeight));
  });
}

function isCancelledReply(message: AgentMessage | undefined) {
  return message?.role === 'assistant' && (message.skillCallout?.status === 'cancelled'
    || message.executionSteps?.some(({ status }) => status === 'cancelled'));
}

export function useAgentController({ sessionId, flow, messages, setMessages, prompt, setPrompt, images, attachments, isUploading,
  clearAttachments, saveHistory, onBeforeBuild, flush, focusNodes, generation, generationReady, marketingVideoSettings, onMarketingVideoSelected, chatModel,
}: {
  sessionId: string;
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
  marketingVideoSettings?: AgentVideoSelection;
  onMarketingVideoSelected?: () => void;
  chatModel?: AgentChatModelId;
  clearAttachments: () => void;
  saveHistory: () => void;
  onBeforeBuild: () => void;
  flush: () => Promise<boolean>;
  focusNodes: (nodes: WorkflowNode[]) => void;
}) {
  const [isLoading, setLoading] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const activeRun = useRef<{ sessionId: string; assistantId: string; controller: AbortController } | null>(null);
  const currentImages = useRef(images);
  const imageAspectRatios = useRef(new Map<string, ImageAspectRatio>());
  useEffect(() => { currentImages.current = images; }, [images]);
  useEffect(() => () => { activeRun.current?.controller.abort(); }, []);

  const updateExecution = (assistantId: string, status: AgentExecutionStep['status'], nextStep?: AgentExecutionStep['id']) => {
    setMessages((items) => items.map((message) => {
      if (message.id !== assistantId) return message;
      const currentSteps = message.executionSteps ?? [];
      if (nextStep && currentSteps.at(-1)?.id === nextStep) return message;
      const steps = currentSteps.map((step) => step.status === 'running' ? { ...step, status } : step);
      if (nextStep) steps.push({ id: nextStep, status: 'running' });
      return { ...message, executionSteps: steps };
    }));
  };

  const stop = (targetSessionId: string) => {
    const run = activeRun.current;
    if (!run || run.sessionId !== targetSessionId) return;
    run.controller.abort(stoppedByUser);
    activeRun.current = null;
    setLoading(false);
    setStreamingMessageId((current) => current === run.assistantId ? null : current);
    const stopTask = (task: AgentWorkflowTask): AgentWorkflowTask => task.status === 'ready' || task.status === 'generating'
      ? { ...task, status: 'cancelled' }
      : task;
    setMessages((items) => items.map((message) => message.id === run.assistantId ? {
      ...message,
      skillCallout: message.skillCallout ? { ...message.skillCallout, status: 'cancelled' } : undefined,
      text: message.text || (message.workflows?.length || message.workflow ? '' : '已停止。'),
      ...(message.workflow ? { workflow: stopTask(message.workflow) } : {}),
      ...(message.workflows ? { workflows: message.workflows.map(stopTask) } : {}),
      executionSteps: message.executionSteps?.map((step) => step.status === 'running' ? { ...step, status: 'cancelled' } : step),
    } : message));
  };

  const updateTask = (id: string, update: Partial<Pick<AgentWorkflowTask, 'status' | 'error' | 'result'>>) => setMessages((items) => items.map((message) => {
    if (message.workflow?.id === id) return { ...message, workflow: { ...message.workflow, ...update } };
    if (message.workflows?.some((task) => task.id === id)) {
      return { ...message, workflows: message.workflows.map((task) => task.id === id ? { ...task, ...update } : task) };
    }
    return message;
  }));

  const executeWorkflow = async (assistantId: string, task: AgentWorkflowTask, signal: AbortSignal) => {
    try {
      signal.throwIfAborted();
      const result = await runAgentWorkflow(task, flow, {
        signal,
        flush,
        onStage: (stage) => updateExecution(assistantId, 'complete', stage),
        wasStopped: () => signal.reason === stoppedByUser,
      });
      if (!result?.outputs.length) throw new Error('生成流程未返回可用的结果。');
      if (!signal.aborted) updateTask(task.id, { status: 'succeeded', error: undefined, result });
      return { result };
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : '生成失败，请到画布检查。';
      if (!signal.aborted) updateTask(task.id, { status: 'failed', error });
      return { error };
    }
  };

  const finishWorkflows = async (assistantId: string, tasks: AgentWorkflowTask[], signal: AbortSignal, skillId?: string) => {
    if (signal.aborted) return;
    const jobs = await Promise.all(tasks.map(async (task) => {
      const { result, error } = await executeWorkflow(assistantId, task, signal);
      return {
        kind: task.kind ?? 'image',
        title: task.plan.title,
        direction: task.plan.summary,
        expected: task.kind === 'storyboard' ? task.plan.rows * task.plan.columns
          : task.kind === 'video' || task.kind === 'motion-capture' ? 1 : task.plan.count ?? 1,
        outputs: result?.outputs.map(({ title }) => ({ title })) ?? [],
        error,
      };
    }));
    if (signal.aborted) return;
    updateExecution(assistantId, jobs.every(({ error }) => error) ? 'failed' : 'complete', 'summary');
    if (tasks.some((task) => task.kind === 'storyboard' || task.kind === 'motion-capture')) {
      const summary = tasks.map((task, index) => {
        const job = jobs[index];
        if (job.error) return `${task.plan.title}处理失败：${job.error}`;
        if (task.kind === 'storyboard') return `${task.plan.title}已按 ${task.plan.rows}×${task.plan.columns} 裁切为 ${task.plan.rows * task.plan.columns} 张分镜。`;
        if (task.kind === 'motion-capture') return `${task.plan.title}的深度视频已处理完成。`;
        return `${task.plan.title}已完成。`;
      }).join('\n');
      setMessages((items) => items.map((message) => message.id === assistantId
        ? { ...message, resultSummary: { text: summary } } : message));
      updateExecution(assistantId, jobs.every(({ error }) => error) ? 'failed' : 'complete');
      return;
    }
    try {
      const response = await fetch('/api/agent/results', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobs, skillId, chatModel, revision: Boolean(tasks[0]?.revision) }),
        signal });
      if (!response.ok) throw new Error('结果汇总失败。');
      const { summary } = await response.json() as { summary?: AgentResultSummary };
      if (signal.aborted) return;
      if (!summary) throw new Error('结果汇总为空。');
      setMessages((items) => items.map((message) => message.id === assistantId ? { ...message, resultSummary: summary } : message));
      updateExecution(assistantId, 'complete');
    } catch {
      if (!signal.aborted) updateExecution(assistantId, 'failed');
    }
  };

  const executeImageSetProposal = async (
    proposal: AgentImageSetProposal,
    proposalMessageId: string | undefined,
    assistantId: string,
    assistantText: string,
    signal: AbortSignal,
    callout?: AgentMessage['skillCallout'],
  ) => {
    updateExecution(assistantId, 'complete', 'canvas');
    await nextFrame();
    signal.throwIfAborted();
    const currentNodes = flow.getNodes();
    const currentEdges = flow.getEdges();
    const version = messages.reduce((count, message) => count + (message.workflows?.length ?? Number(Boolean(message.workflow))), 0) + 1;
    const built = buildAgentImageSetWorkflows(proposal, currentImages.current.filter((asset) => asset.mediaKind === 'image'), currentNodes, currentEdges, version);
    saveHistory();
    onBeforeBuild();
    flow.setNodes([...currentNodes.map((node) => ({ ...node, selected: false, data: { ...node.data, configOpen: false } })), ...built.nodes]);
    if (built.edges.length) flow.setEdges([...currentEdges, ...built.edges]);
    setMessages((items) => items.map((message) => {
      if (message.id === assistantId) {
        return { ...message, text: assistantText || proposal.summary, skillCallout: callout, workflows: built.tasks };
      }
      if (proposalMessageId && message.id === proposalMessageId && message.imageSetProposal?.id === proposal.id) {
        return { ...message, imageSetProposal: { ...message.imageSetProposal, status: 'confirmed' } };
      }
      if (message.workflow?.status === 'ready' && getAgentTaskStatus(message.workflow, currentNodes, currentEdges) === 'ready') {
        return { ...message, workflow: { ...message.workflow, status: 'superseded' } };
      }
      if (message.workflows?.length) return { ...message, workflows: message.workflows.map((task) => task.status === 'ready'
        && getAgentTaskStatus(task, currentNodes, currentEdges) === 'ready' ? { ...task, status: 'superseded' } : task) };
      return message;
    }));
    requestAnimationFrame(() => { if (!signal.aborted) focusNodes(built.nodes); });
    await nextFrame();
    await finishWorkflows(assistantId, built.tasks, signal, callout?.id);
  };

  const send = async () => {
    const text = prompt.trim() || (attachments.length ? '请根据这些素材帮我准备一个生成流程。' : '');
    if (!text || activeRun.current || isUploading) return;
    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    activeRun.current = { sessionId, assistantId, controller };
    setLoading(true);
    setStreamingMessageId(assistantId);
    const user: AgentMessage = { id: crypto.randomUUID(), role: 'user', text, ...(attachments.length ? { attachments } : {}) };
    const conversation = messages.filter((message, index) => !isCancelledReply(message)
      && !(message.role === 'user' && isCancelledReply(messages[index + 1])));
    const history = [...conversation.filter((message) => message.text.trim()).slice(-39), user];
    setMessages((items) => [...items, user, { id: assistantId, role: 'assistant', text: '', executionSteps: [{ id: 'routing', status: 'running' }] }]);
    setPrompt('');
    clearAttachments();
    let assistantText = '';
    let plan: AgentPlan | null = null;
    let revisionId: string | undefined;
    let imageSet: { proposal: AgentImageSetProposal; execute: boolean; replacesPending?: boolean } | undefined;
    let marketingVideoProposal: { proposal: AgentMarketingVideoProposal; replacesPending?: boolean } | undefined;
    let productProfile: AgentProductProfile | undefined;
    let pendingProposalMessageId: string | undefined;
    let confirmedProposal: AgentImageSetProposal | undefined;
    let pendingMarketingVideoProposalMessageId: string | undefined;
    let confirmedMarketingVideoProposal: AgentMarketingVideoProposal | undefined;
    let skillCallout: AgentMessage['skillCallout'];
    let videoProvider = 'xcmapi';
    let completed = false;
    const updateAssistant = (text: string, task?: AgentWorkflowTask, imageSetProposal?: AgentImageSetProposal,
      callout?: AgentMessage['skillCallout'], marketingProposal?: AgentMarketingVideoProposal) => {
      assistantText = text;
      setMessages((items) => items.map((message) => message.id === assistantId ? { ...message, text,
        ...(task ? { workflow: task } : {}), ...(imageSetProposal ? { imageSetProposal } : {}),
        ...(callout ? { skillCallout: callout } : {}), ...(marketingProposal ? { marketingVideoProposal: marketingProposal } : {}) } : message));
    };
    try {
      const available = images.filter((image) => image.canReference);
      const required = extractMentionedReferenceNames(text);
      if (required.some((name) => !available.some((image) => image.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()))) {
        throw new Error('有 @ 素材不可用，请重新选择当前画布中的有效素材。');
      }
      const previousTask = [...conversation].reverse().map((message) => message.workflow ?? message.workflows?.at(-1))
        .find((task) => task !== undefined && (task.kind === 'video' || task.kind === 'image' || task.kind === undefined));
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
        } else if (previousTask.kind === 'image' || previousTask.kind === undefined) {
          const config = getImageNodeConfig(previousNode, flow.getNodes(), flow.getEdges());
          previousPlan = { ...previousTask.plan, ...config, referenceNames: extractMentionedReferenceNames(config.prompt) };
        }
      }
      const selectedImages = new Set(getImplicitlySelectedImageNames(flow.getNodes(), required)
        .map((name) => name.toLocaleLowerCase()));
      const selectedCanvasAssets = new Set(available.filter(({ canvasNodeId }) => canvasNodeId
        && flow.getNode(canvasNodeId)?.selected).map(({ referenceName }) => referenceName.toLocaleLowerCase()));
      const attachmentUrls = new Set(attachments.map(({ url }) => url));
      const availableImages = available.filter((asset) => asset.mediaKind === 'image');
      const hasExplicitReference = (asset: AgentImageAsset) => required.some((name) => name.toLocaleLowerCase() === asset.referenceName.toLocaleLowerCase());
      const isSelectedReference = (asset: AgentImageAsset) => selectedImages.has(asset.referenceName.toLocaleLowerCase());
      const isAttachedReference = (asset: AgentImageAsset) => attachmentUrls.has(asset.storageUrl ?? asset.url);
      const aspectAssets = generation.kind === 'image' && generation.aspectRatioMode === 'auto'
        ? availableImages.filter((asset) => hasExplicitReference(asset) || isSelectedReference(asset)
          || isAttachedReference(asset) || availableImages.length === 1)
        .sort((left, right) => Number(hasExplicitReference(right)) - Number(hasExplicitReference(left))
          || Number(isSelectedReference(right)) - Number(isSelectedReference(left))
          || Number(isAttachedReference(right)) - Number(isAttachedReference(left)))
          .slice(0, 16)
        : [];
      const sourceAspectRatios = new Map<string, ImageAspectRatio>();
      await Promise.all(aspectAssets.map(async (asset) => {
        const key = imageAssetKey(asset.media);
        let aspectRatio = imageAspectRatios.current.get(key);
        if (!aspectRatio) {
          aspectRatio = await readImageAspectRatio(asset.url);
          if (aspectRatio) imageAspectRatios.current.set(key, aspectRatio);
        }
        if (aspectRatio) sourceAspectRatios.set(asset.referenceName.toLocaleLowerCase(), aspectRatio);
      }));
      const metadata = (kind: string) => available.filter((asset) => asset.mediaKind === kind).map(({ referenceName, fileName, durationSeconds }) => ({
        referenceName, fileName, ...(durationSeconds ? { durationSeconds } : {}),
        ...(kind === 'image' && sourceAspectRatios.has(referenceName.toLocaleLowerCase())
          ? { aspectRatio: sourceAspectRatios.get(referenceName.toLocaleLowerCase()) } : {}),
      }));
      const textNodes = flow.getNodes().filter((node) => node.data.kind === 'prompt').slice(0, 20).map((node) => ({
        title: node.data.title || '文本',
        content: (node.data.analysis?.trim() || node.data.body.trim()).slice(0, 12_000),
      })).filter((node) => node.content);
      const visualCandidates = available.filter((asset) => asset.mediaKind === 'image' || asset.mediaKind === 'video');
      const priorityVisualNames = new Set([...required, ...selectedCanvasAssets]);
      const priorityVisualUrls = new Set(attachments.map(({ url }) => url));
      const prioritizedVisualCandidates = [
        ...visualCandidates.filter((asset) => priorityVisualNames.has(asset.referenceName.toLocaleLowerCase())
          || priorityVisualUrls.has(asset.url) || (asset.storageUrl && priorityVisualUrls.has(asset.storageUrl))),
        ...visualCandidates.filter((asset) => !priorityVisualNames.has(asset.referenceName.toLocaleLowerCase())
          && !priorityVisualUrls.has(asset.url) && !(asset.storageUrl && priorityVisualUrls.has(asset.storageUrl))),
      ];
      const visualAssets = prioritizedVisualCandidates.slice(0, 40).map((asset) => ({
        kind: asset.mediaKind as 'image' | 'video',
        referenceName: asset.referenceName, fileName: asset.fileName, mimeType: asset.mimeType, url: asset.url,
        ...(asset.storageUrl ? { storageUrl: asset.storageUrl } : {}),
        selected: selectedImages.has(asset.referenceName.toLocaleLowerCase()) || selectedCanvasAssets.has(asset.referenceName.toLocaleLowerCase()),
      }));
      const canvas: AgentPlanningContext = { images: metadata('image'), videos: metadata('video'), audios: metadata('audio'),
        textNodes, visualAssets, previousPlan, ...(generationReady ? { generation } : {}) };
      const previousProductProfiles = collectAgentProductProfiles(conversation, available);
      if (previousProductProfiles.length) canvas.previousProductProfiles = previousProductProfiles;
      const liveNodes = flow.getNodes();
      const liveEdges = flow.getEdges();
      const nodesById = new Map(liveNodes.map((node) => [node.id, node]));
      const revisionSignatures = new Map<string, string>();
      const aliasesByUrl = new Map(available.map((asset) => [imageAssetKey(asset.media), asset.referenceName]));
      const targets: NonNullable<AgentPlanningContext['imageRevisionTargets']> = [];
      for (const message of [...messages].reverse()) {
        const latest = targets.length === 0;
        for (const task of message.workflows ?? (message.workflow ? [message.workflow] : [])) {
          if (task.kind !== 'image' && task.kind !== undefined) continue;
          for (const id of new Set(task.result?.outputs.map(({ nodeId }) => nodeId) ?? [task.imageNodeId])) {
            const node = nodesById.get(id);
            if (targets.length >= 40 || revisionSignatures.has(id) || node?.data.imageGenerationStatus !== 'succeeded' || !node.data.media) continue;
            const config = getImageNodeConfig(node, liveNodes, liveEdges);
            const target = parseImagePlan({ ...task.plan, ...config, count: 1, title: node.data.title.slice(0, 100),
              referenceNames: extractMentionedReferenceNames(config.prompt) }, canvas, [config.model]);
            if (!target) continue;
            targets.push({ id, label: node.data.title.slice(0, 150), plan: target,
              referenceName: aliasesByUrl.get(imageAssetKey(node.data.media)) ?? null, skillId: message.skillCallout?.id, latest });
            revisionSignatures.set(id, imageWorkflowSignature(id, liveNodes, liveEdges));
          }
        }
      }
      if (targets.length) canvas.imageRevisionTargets = targets;
      if (available.length > 500) throw new Error('当前素材数量超过 500 个，请拆分画布后再编排。');
      const lastWork = [...conversation].reverse().find((message) => message.imageSetProposal || message.marketingVideoProposal || message.workflow || message.workflows?.length);
      const pendingProposalMessage = lastWork?.imageSetProposal?.status === 'awaiting_confirmation' ? lastWork : undefined;
      const pendingProposal = pendingProposalMessage?.imageSetProposal;
      pendingProposalMessageId = pendingProposalMessage?.id;
      if (pendingProposal) canvas.pendingProposal = pendingProposal;
      const pendingMarketingVideoProposalMessage = lastWork?.marketingVideoProposal?.status === 'awaiting_confirmation' ? lastWork : undefined;
      const pendingMarketingVideoProposal = pendingMarketingVideoProposalMessage?.marketingVideoProposal;
      pendingMarketingVideoProposalMessageId = pendingMarketingVideoProposalMessage?.id;
      if (pendingMarketingVideoProposal) canvas.pendingMarketingVideoProposal = pendingMarketingVideoProposal;
      const response = await fetch('/api/agent/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history.map(({ role, text: content, attachments }) => ({ role, content, attachments })), canvas,
          chatModel, generationReady, ...(marketingVideoSettings?.model ? { marketingVideoSettings } : {}), ...(generationReady ? { generation } : {}) }), signal: controller.signal });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || '对话请求失败，请稍后重试。');
      }
      if (!response.body) throw new Error('浏览器无法读取流式回复。');
      controller.signal.throwIfAborted();
      if (response.headers.get('X-Agent-Stage') === 'planning') updateExecution(assistantId, 'complete', 'planning');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const consume = (frame: string) => {
        controller.signal.throwIfAborted();
        const lines = frame.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
        if (!lines.length) return;
        const event = JSON.parse(lines.join('\n')) as { type?: string; token?: string; error?: string; plan?: AgentPlan; targetId?: string; proposal?: AgentImageSetProposal; marketingVideoProposal?: AgentMarketingVideoProposal; proposalId?: string; replacesPending?: boolean; profile?: AgentProductProfile; id?: string; name?: string; supportingSkills?: NonNullable<AgentMessage['skillCallout']>['supportingSkills']; videoProvider?: string; stage?: NonNullable<AgentMessage['skillCallout']>['stage']; continuation?: 'revision' | 'proposal'; visionFailed?: boolean; researchFailed?: boolean };
        if (event.type === 'skill' && typeof event.id === 'string' && typeof event.name === 'string') {
          skillCallout = { id: event.id, name: event.name, supportingSkills: event.supportingSkills, status: 'running', stage: event.stage, reused: Boolean(event.continuation) };
          if (event.id === 'marketing-video') {
            if (marketingVideoSettings?.model) {
              canvas.generation = marketingVideoSettings;
              canvas.generationEnabled = true;
            }
            onMarketingVideoSelected?.();
          }
          updateExecution(assistantId, 'complete', event.continuation ?? event.stage ?? 'planning');
          updateAssistant(assistantText, undefined, undefined, skillCallout);
        }
        if (event.type === 'progress' && event.continuation) updateExecution(assistantId, 'complete', event.continuation);
        if (event.type === 'progress' && event.stage) {
          updateExecution(assistantId, event.visionFailed || event.researchFailed ? 'failed' : 'complete', event.stage);
          if (skillCallout?.status === 'running') {
            skillCallout = { ...skillCallout, stage: event.stage };
            updateAssistant(assistantText, undefined, undefined, skillCallout);
          }
        }
        if (event.type === 'token' && typeof event.token === 'string') {
          updateAssistant(assistantText + event.token);
        }
        if ((event.type === 'proposal' || event.type === 'image_set_workflow') && event.proposal) {
          imageSet = { proposal: event.proposal, execute: event.type === 'image_set_workflow', replacesPending: event.replacesPending };
        }
        if (event.type === 'marketing_video_proposal' && event.marketingVideoProposal) {
          const received = parsePendingMarketingVideoProposal(event.marketingVideoProposal, canvas, event.marketingVideoProposal.videoPlan.model, 'marketing-video');
          if (!received) throw new Error('营销视频方案无效，未创建视频节点。');
          marketingVideoProposal = { proposal: received, replacesPending: event.replacesPending };
        }
        if (event.type === 'product_profile') productProfile = event.profile;
        if (event.type === 'image_set_confirmation') {
          if (!pendingProposal || !pendingProposalMessageId || event.proposalId !== pendingProposal.id) {
            throw new Error('没有找到对应的待确认图片方案，未开始生成。');
          }
          confirmedProposal = pendingProposal;
        }
        if (event.type === 'marketing_video_confirmation') {
          if (!pendingMarketingVideoProposal || !pendingMarketingVideoProposalMessageId || event.proposalId !== pendingMarketingVideoProposal.id) {
            throw new Error('没有找到对应的待确认营销视频方案，未开始生成。');
          }
          confirmedMarketingVideoProposal = pendingMarketingVideoProposal;
        }
        if (event.type === 'error') throw new Error(event.error || '流程规划失败，未修改画布。');
        if (event.type === 'workflow') {
          if (plan) throw new Error('收到重复的流程方案，未修改画布。');
          const target = canvas.imageRevisionTargets?.find(({ id }) => id === event.targetId);
          if (event.targetId && (!target || !event.plan || isVideoPlan(event.plan) || isAgentStoryboardPlan(event.plan) || isAgentMotionCapturePlan(event.plan))) {
            throw new Error('要修改的图片节点已不可用。');
          }
          revisionId = target?.id;
          // The server enforces its model allowlist; the client also checks aliases, options and structure.
          plan = event.plan && isVideoPlan(event.plan)
            ? parseVideoPlan(event.plan, canvas, event.plan.model, required)
            : event.plan && isAgentStoryboardPlan(event.plan)
              ? parseAgentStoryboardPlan(event.plan, canvas, required)
              : event.plan && isAgentMotionCapturePlan(event.plan)
                ? parseAgentMotionCapturePlan(event.plan, canvas, required)
                : parseImagePlan(event.plan, canvas, typeof event.plan?.model === 'string' ? [event.plan.model] : [],
                  required.filter((name) => name.toLowerCase() !== target?.referenceName?.toLowerCase()));
          if (typeof event.videoProvider === 'string') videoProvider = event.videoProvider;
          if (!plan) throw new Error('流程中的素材引用或参数无效，未修改画布。');
          let specificationsMatch = true;
          if (isVideoPlan(plan)) {
            specificationsMatch = canvas.generation?.kind === 'video' && plan.model === canvas.generation.model
              && plan.aspectRatio === canvas.generation.aspectRatio && plan.resolution === canvas.generation.resolution;
          } else if (isAgentStoryboardPlan(plan) || isAgentMotionCapturePlan(plan)) {
            specificationsMatch = true;
          } else {
            specificationsMatch = canvas.generation?.kind === 'image' && (canvas.generation.modelMode === 'auto' || plan.model === canvas.generation.model)
              && (canvas.generation.aspectRatioMode === 'auto' || plan.aspectRatio === canvas.generation.aspectRatio)
              && (canvas.generation.sizeMode === 'auto' || plan.size === canvas.generation.size);
          }
          if (target) {
            if (isAgentStoryboardPlan(plan) || isAgentMotionCapturePlan(plan) || isVideoPlan(plan)) throw new Error('续改规格与原图片节点不一致。');
            if (plan.count !== 1 || plan.model !== target.plan.model || plan.aspectRatio !== target.plan.aspectRatio || plan.size !== target.plan.size) {
              throw new Error('续改规格与原图片节点不一致。');
            }
          } else if (!isAgentStoryboardPlan(plan) && !isAgentMotionCapturePlan(plan)
            && ((isVideoPlan(plan) ? 'video' : 'image') !== canvas.generation?.kind || !specificationsMatch)) {
            throw new Error('流程规格与本轮选择不一致，请重新发送。');
          }
        }
        if (event.type === 'done') {
          completed = true;
          updateExecution(assistantId, 'complete');
          if (skillCallout) skillCallout = { ...skillCallout, status: 'complete' };
      if (!plan || isVideoPlan(plan)) updateAssistant(assistantText, undefined, undefined, skillCallout);
        }
      };
      try {
        while (true) {
          const { value, done } = await reader.read();
          buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');
          let boundary = buffer.indexOf('\n\n');
          while (boundary >= 0) { consume(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2); boundary = buffer.indexOf('\n\n'); }
          if (completed) break;
          if (done) { if (buffer.trim()) consume(buffer); break; }
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (!completed) throw new Error('回复连接已中断，未修改画布。请重新发送。');
      if (controller.signal.aborted) return;
      setStreamingMessageId((current) => current === assistantId ? null : current);
      const getReferenceKeys = (names: string[]) => {
        const wanted = new Set(names.map((name) => name.toLowerCase()));
        const keys = available.filter(({ referenceName }) => wanted.has(referenceName.toLowerCase())).map(({ media }) => imageAssetKey(media));
        return keys.length && keys.length === wanted.size ? keys : undefined;
      };
      if (productProfile) {
        const profile = productProfile;
        const productReferenceKeys = getReferenceKeys(profile.referenceNames);
        if (productReferenceKeys) setMessages((items) => items.map((message) => message.id === assistantId
          ? { ...message, productProfile: { ...profile, productReferenceKeys } } : message));
      }
      if (imageSet) {
        const { proposal: received, execute, replacesPending } = imageSet;
        const productReferenceKeys = getReferenceKeys(received.items.flatMap(({ plan }) => plan.referenceNames));
        const saved = productReferenceKeys ? { ...received, productReferenceKeys } : received;
        if (execute) {
          if (productReferenceKeys && Array.isArray(received.productInfo)) {
            const profile: AgentProductProfile = {
              skillId: received.skillId,
              referenceNames: [...new Set(received.items.flatMap(({ plan }) => plan.referenceNames))],
              productInfo: received.productInfo,
              globalStyle: received.globalStyle,
              productSources: received.productSources,
              productEvidence: received.productEvidence,
              productResearchStatus: received.productResearchStatus,
            };
            setMessages((items) => items.map((message) => message.id === assistantId
              ? { ...message, productProfile: { ...profile, productReferenceKeys } } : message));
          }
          await executeImageSetProposal(saved, undefined, assistantId, assistantText || saved.summary, controller.signal, skillCallout);
          return;
        }
        updateAssistant(assistantText || saved.summary, undefined, saved, skillCallout);
        if (pendingProposalMessageId && replacesPending) setMessages((items) => items.map((message) => message.id === pendingProposalMessageId
          && message.imageSetProposal?.status === 'awaiting_confirmation'
          ? { ...message, imageSetProposal: { ...message.imageSetProposal, status: 'replaced' } } : message));
        return;
      }
      if (marketingVideoProposal) {
        const { proposal, replacesPending } = marketingVideoProposal;
        updateAssistant(assistantText || proposal.summary, undefined, undefined, skillCallout, proposal);
        if (pendingMarketingVideoProposalMessageId && replacesPending) {
          setMessages((items) => items.map((message) => message.id === pendingMarketingVideoProposalMessageId
            && message.marketingVideoProposal?.status === 'awaiting_confirmation'
            ? { ...message, marketingVideoProposal: { ...message.marketingVideoProposal, status: 'replaced' } } : message));
        }
        return;
      }
      if (confirmedProposal && pendingProposalMessageId) {
        await executeImageSetProposal(confirmedProposal, pendingProposalMessageId, assistantId, assistantText, controller.signal, skillCallout);
        return;
      }
      if (confirmedMarketingVideoProposal && pendingMarketingVideoProposalMessageId) {
        const confirmed = confirmedMarketingVideoProposal;
        setMessages((items) => items.map((message) => {
          const proposal = message.marketingVideoProposal;
          return message.id === pendingMarketingVideoProposalMessageId && proposal?.id === confirmed.id
            ? { ...message, marketingVideoProposal: { ...proposal, status: 'confirmed' } } : message;
        }));
        plan = confirmed.videoPlan;
        assistantText ||= confirmed.summary;
      }
      if (plan) {
        const preparedPlan = plan as AgentPlan;
        assistantText ||= preparedPlan.summary;
        if (isVideoPlan(preparedPlan)) updateAssistant(assistantText);
        updateExecution(assistantId, 'complete', 'canvas');
        await nextFrame();
        if (controller.signal.aborted) return;
        const currentNodes = flow.getNodes();
        const currentEdges = flow.getEdges();
        const version = messages.reduce((count, message) => count + (message.workflows?.length ?? Number(Boolean(message.workflow))), 0) + 1;
        if (revisionId && !('kind' in preparedPlan)) {
          const target = currentNodes.find((node) => node.id === revisionId);
          if (!target || target.data.imageGenerationStatus !== 'succeeded'
            || imageWorkflowSignature(target.id, currentNodes, currentEdges) !== revisionSignatures.get(target.id)) {
            throw new Error('图片节点或参考素材已变化，请重新发送修改需求。');
          }
          const revised = buildAgentImageRevision(preparedPlan, target, currentImages.current, currentNodes, currentEdges, version);
          saveHistory();
          flow.setNodes(revised.nodes);
          flow.setEdges(revised.edges);
          updateAssistant(assistantText, revised.task, undefined, skillCallout);
          requestAnimationFrame(() => { if (!controller.signal.aborted) focusNodes([revised.target]); });
          await nextFrame();
          if (!controller.signal.aborted) await finishWorkflows(assistantId, [revised.task], controller.signal, skillCallout?.id);
          return;
        }
        const built = isVideoPlan(preparedPlan)
          ? buildAgentVideoWorkflow(preparedPlan, currentImages.current, currentNodes, currentEdges, version, videoProvider)
          : isAgentStoryboardPlan(preparedPlan)
            ? buildAgentStoryboardWorkflow(preparedPlan, currentImages.current, currentNodes, currentEdges, version)
            : isAgentMotionCapturePlan(preparedPlan)
              ? buildAgentMotionCaptureWorkflow(preparedPlan, currentImages.current, currentNodes, currentEdges, version)
              : buildAgentImageWorkflow(preparedPlan, currentImages.current.filter((asset) => asset.mediaKind === 'image'), currentNodes, currentEdges, version);
        saveHistory();
        onBeforeBuild();
        flow.setNodes([...currentNodes.map((node) => ({ ...node, selected: false, data: { ...node.data, configOpen: false } })), ...built.nodes]);
        if (built.edges.length) flow.setEdges([...currentEdges, ...built.edges]);
        setMessages((items) => items.map((message) => {
          if (message.id === assistantId) return { ...message, text: assistantText, workflow: built.task, skillCallout };
          if (message.workflow?.status === 'ready' && getAgentTaskStatus(message.workflow, currentNodes, currentEdges) === 'ready') {
            return { ...message, workflow: { ...message.workflow, status: 'superseded' } };
          }
          if (message.workflows?.length) return { ...message, workflows: message.workflows.map((task) => task.status === 'ready'
            && getAgentTaskStatus(task, currentNodes, currentEdges) === 'ready' ? { ...task, status: 'superseded' } : task) };
          return message;
        }));
        requestAnimationFrame(() => { if (!controller.signal.aborted) focusNodes(built.nodes); });
        await nextFrame();
        if (!controller.signal.aborted) await finishWorkflows(assistantId, [built.task], controller.signal, skillCallout?.id);
      } else if (!assistantText) updateAssistant('模型没有返回方案，请重新描述你的需求。');
    } catch (cause) {
      if (!controller.signal.aborted) {
        setStreamingMessageId((current) => current === assistantId ? null : current);
        updateExecution(assistantId, 'failed');
        if (skillCallout) skillCallout = { ...skillCallout, status: 'failed' };
        const error = cause instanceof Error ? cause.message : '对话失败，请重试。';
        updateAssistant(`${assistantText ? `${assistantText}\n\n` : ''}${error}`, undefined, undefined, skillCallout);
      }
    } finally {
      if (activeRun.current?.controller === controller) {
        activeRun.current = null;
        setStreamingMessageId((current) => current === assistantId ? null : current);
        setLoading(false);
      }
    }
  };

  return { isLoading, streamingMessageId, send, stop };
}
