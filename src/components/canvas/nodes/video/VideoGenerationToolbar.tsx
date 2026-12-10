'use client';

import { GenerationPointsCost } from '@/components/GenerationPointsCost';
import { getVideoPointsCost } from '@/features/points/pricing';

import { ArrowUp, AtSign, CircleAlert, LoaderCircle, Maximize2, Minimize2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import { defaultVideoNodeConfig } from '@/components/canvas/node-palette';
import { captureDialogTrigger, type DialogTrigger } from '@/components/ElasticDialog';
import { GenerationPanelDialog } from '@/components/canvas/nodes/shared/GenerationPanelDialog';
import { PromptReferenceEditor, type PromptReferenceCandidate, type PromptReferenceEditorHandle } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { GenerationControls } from '@/components/canvas/nodes/shared/GenerationControls';
import styles from '@/components/canvas/nodes/shared/GenerationControls.module.css';
import { ReferenceMediaPicker } from '@/components/canvas/nodes/shared/ReferenceMediaPicker';
import { getVideoReferences } from '@/features/video-generation/references';
import { runVideoNodeGeneration } from '@/features/video-generation/workflow';
import { getVideoModelProfile } from '@/features/video-generation/models';
import type { PublicVideoProviderConfig } from '@/features/video-generation/types';
import type { VideoNodeConfig, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { useNodeReferenceUploads } from '@/features/node-references/use-node-reference-uploads';
import { videoReferenceAccept } from '@/features/node-references/uploads';
import { getLinkedPromptText, getPromptNodeText, syncLinkedPrompt } from '@/lib/workflow-prompts';

function getVideoConfig(config: VideoNodeConfig | undefined): VideoNodeConfig {
  return { ...defaultVideoNodeConfig, ...config };
}

export function VideoGenerationToolbar({ id, data, hidden }: { id: string; data: WorkflowNode['data']; hidden: boolean }) {
  const flow = useReactFlow<WorkflowNode>();
  const referenceEdges = useStore((state) => {
    const incoming = state.edges.filter((edge) => edge.target === id);
    const linkedPrompts = new Set(incoming.filter((edge) => state.nodeLookup.get(edge.source)?.data.kind === 'prompt').map((edge) => edge.source));
    return [...incoming, ...state.edges.filter((edge) => linkedPrompts.has(edge.target))] as WorkflowEdge[];
  }, shallow);
  const linkedPrompt = useStore((state) => getLinkedPromptText(id, state.nodes as WorkflowNode[], state.edges as WorkflowEdge[]));
  const referenceNodeIds = useMemo(() => new Set([id, ...referenceEdges.map((edge) => edge.source)]), [id, referenceEdges]);
  const connectedReferenceNodes = useStore((state) => (state.nodes as WorkflowNode[]).filter((node) => referenceNodeIds.has(node.id)), shallow);
  const linkedTextNodes = useMemo(() => connectedReferenceNodes.filter((node) => node.data.kind === 'prompt').map((node) => ({
    nodeId: node.id, title: node.data.title || '文本', content: getPromptNodeText(node),
  })), [connectedReferenceNodes]);
  const candidates = useMemo<PromptReferenceCandidate[]>(() => getVideoReferences(id, connectedReferenceNodes,
    referenceEdges), [id, connectedReferenceNodes, referenceEdges]);
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const candidate of candidates) {
      if (!candidate.referenceName) continue;
      const key = candidate.referenceName.toLocaleLowerCase();
      const previous = counts.get(key);
      counts.set(key, { label: candidate.referenceName, count: (previous?.count ?? 0) + 1 });
    }
    return [...counts.values()].filter((entry) => entry.count > 1).map((entry) => entry.label);
  }, [candidates]);
  const referenceCandidates = useMemo(() => candidates.map((candidate) => ({
    ...candidate,
    canReference: candidate.canReference && !duplicateNames.some((name) => name.toLocaleLowerCase() === candidate.referenceName.toLocaleLowerCase()),
  })), [candidates, duplicateNames]);
  const [config, setConfig] = useState<VideoNodeConfig>(() => getVideoConfig(data.videoConfig));
  const [providerConfig, setProviderConfig] = useState<PublicVideoProviderConfig | null>(null);
  const [isLoadingConfig, setIsLoadingConfig] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const [panelTrigger, setPanelTrigger] = useState<DialogTrigger | null>(null);
  const promptEditorRef = useRef<PromptReferenceEditorHandle>(null);
  const isGenerating = data.videoGenerationStatus === 'generating';
  const activeModel = providerConfig ? providerConfig.model : config.model;
  const activeProvider = providerConfig ? providerConfig.provider : config.provider;
  const modelProfile = getVideoModelProfile(activeModel);
  const uploads = useNodeReferenceUploads(id, 'video', modelProfile.maxReferences);
  const referenceAssets = data.referenceAssets ?? [];
  const isUploading = referenceAssets.some((asset) => asset.media.uploadStatus === 'uploading');
  const hasUnavailableUploads = referenceAssets.some((asset) => asset.media.uploadStatus);
  const activeConfig: VideoNodeConfig = {
    ...config,
    provider: activeProvider,
    model: activeModel,
    resolution: modelProfile.resolutions.includes(config.resolution) ? config.resolution : modelProfile.defaultResolution,
    aspectRatio: modelProfile.aspectRatios.includes(config.aspectRatio) ? config.aspectRatio : modelProfile.defaultAspectRatio,
    duration: Number.isInteger(config.duration) && config.duration >= modelProfile.minDuration && config.duration <= modelProfile.maxDuration
      ? config.duration
      : modelProfile.defaultDuration,
  };

  useEffect(() => {
    const previousLinkedPrompt = data.linkedPromptSnapshot ?? '';
    if (linkedPrompt === previousLinkedPrompt || (!linkedPrompt && !previousLinkedPrompt)) return;
    flow.updateNodeData(id, {
      body: syncLinkedPrompt(data.body, previousLinkedPrompt, linkedPrompt),
      linkedPromptSnapshot: linkedPrompt || undefined,
    });
  }, [data.body, data.linkedPromptSnapshot, flow, id, linkedPrompt]);

  useEffect(() => {
    let isCurrent = true;
    fetch('/api/video/config', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法读取视频服务配置。');
        return response.json() as Promise<PublicVideoProviderConfig>;
      })
      .then((result) => { if (isCurrent) setProviderConfig(result); })
      .catch(() => { if (isCurrent) setNotice('无法读取视频服务配置，请检查服务端状态后重试。'); })
      .finally(() => { if (isCurrent) setIsLoadingConfig(false); });
    return () => { isCurrent = false; };
  }, []);

  const updateConfig = <K extends keyof VideoNodeConfig>(key: K, value: VideoNodeConfig[K]) => {
    const next = { ...config, [key]: value };
    setConfig(next);
    flow.updateNodeData(id, { videoConfig: next });
  };

  const handleGenerate = async () => {
    if (isSubmitting || isGenerating) return;
    setIsSubmitting(true);
    setNotice('正在准备视频生成任务…');
    try {
      await runVideoNodeGeneration(id, flow, { config: activeConfig, waitForCompletion: false });
      setNotice(flow.getNode(id)?.data.videoGenerationStatus === 'succeeded' ? '视频已生成，并显示在画布节点中。' : '任务已提交，正在生成视频…');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '视频生成失败，请稍后重试。');
    } finally { setIsSubmitting(false); }
  };

  const providerReady = Boolean(providerConfig?.supported && providerConfig.apiKeyConfigured && providerConfig.baseUrlConfigured && providerConfig.modelConfigured);
  const expanded = panelTrigger !== null;

  const panel = (
      <form data-node-config-panel className={`nodrag nowheel ${styles.panel} ${expanded ? styles.panelExpanded : ''}`} onKeyDown={(event) => event.stopPropagation()} onSubmit={(event) => { event.preventDefault(); handleGenerate(); }}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <ReferenceMediaPicker candidates={referenceCandidates} textNodes={linkedTextNodes} uploads={referenceAssets} accept={videoReferenceAccept} label="上传视频参考素材" disabled={isSubmitting || isGenerating}
              isUploading={isUploading} error={uploads.error} onUpload={uploads.upload} onRemove={uploads.remove} />
          </div>
          <button type="button" data-generation-panel-trigger={id} data-generation-panel-collapse={expanded ? '' : undefined}
            onClick={(event) => {
              if (expanded) setPanelTrigger(null);
              else setPanelTrigger(captureDialogTrigger(event.currentTarget));
            }}
            className="nodrag nopan mt-1 grid size-9 shrink-0 place-items-center rounded-[10px] text-secondary transition-colors hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            aria-label={expanded ? '收起视频生成面板' : '展开视频生成面板'} title={expanded ? '收起面板' : '展开面板'} aria-expanded={expanded}>
            {expanded ? <Minimize2 size={17} aria-hidden="true" /> : <Maximize2 size={17} aria-hidden="true" />}
          </button>
        </div>
        <PromptReferenceEditor
          ref={promptEditorRef}
          integrated
          expanded={expanded}
          enableSavedPrompts
          value={data.body}
          candidates={referenceCandidates}
          onChange={(value) => flow.updateNodeData(id, { body: value })}
          disabled={isSubmitting || isGenerating}
          ariaLabel="视频生成提示词"
          placeholder="输入想法、产品信息或上传参考，支持“/”使用提示词，“@”添加已有素材"
          emptyHint="没有匹配的参考素材，可点击 ＋ 上传或连接素材节点"
        />
        <div className={styles.footer}>
          <GenerationControls
            disabled={isSubmitting || isGenerating}
            loading={isLoadingConfig}
            model={{ value: activeConfig.model, options: [{ label: activeConfig.model || '未配置模型', value: activeConfig.model }],
              onChange: () => {}, description: providerConfig?.providerLabel }}
            summary={[activeConfig.aspectRatio, activeConfig.resolution, `${activeConfig.duration}s`]}
            groups={[
              { label: '画面比例', kind: 'ratio', value: activeConfig.aspectRatio,
                options: modelProfile.aspectRatios.map((value) => ({ label: value, value })),
                onChange: (value) => updateConfig('aspectRatio', value as VideoNodeConfig['aspectRatio']) },
              { label: '分辨率', value: activeConfig.resolution,
                options: modelProfile.resolutions.map((value) => ({ label: value, value })),
                onChange: (value) => updateConfig('resolution', value as VideoNodeConfig['resolution']) },
              { label: '选择视频生成时长', kind: 'slider', value: String(activeConfig.duration),
                min: modelProfile.minDuration, max: modelProfile.maxDuration,
                onChange: (value) => updateConfig('duration', Number(value)) },
            ]}
          />
          <button type="button" className={styles.referenceButton} aria-label="引用参考素材" title="引用参考素材" disabled={isSubmitting || isGenerating}
            onMouseDown={(event) => event.preventDefault()} onClick={() => promptEditorRef.current?.openReferences()}><AtSign size={19} aria-hidden="true" /></button>
          <GenerationPointsCost points={getVideoPointsCost(activeConfig.model)} />
          <button type="submit" className={styles.generateButton} aria-label={isSubmitting ? '正在提交视频任务' : isGenerating ? '正在生成视频' : '生成视频'} title={isSubmitting ? '正在提交视频任务' : isGenerating ? '正在生成视频' : '生成视频'} disabled={isSubmitting || isGenerating || hasUnavailableUploads || !data.body.trim() || !providerReady}>
            {isSubmitting || isGenerating ? <LoaderCircle className="animate-spin" size={19} aria-hidden="true" /> : <ArrowUp size={21} aria-hidden="true" />}
          </button>
        </div>
        {!isLoadingConfig && !providerReady ? <p className="mt-2 text-[11px] text-danger" role="status">请先配置视频服务后再生成。</p> : null}
        {notice ? <div className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-secondary" role="status"><CircleAlert className="mt-0.5 shrink-0" size={13} />{notice}</div> : null}
      </form>
  );

  return hidden ? null : <>
    <NodeToolbar position={Position.Bottom} offset={22} align="center" className="nodrag nopan !z-50 w-[min(690px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">{expanded ? null : panel}</NodeToolbar>
    <GenerationPanelDialog trigger={panelTrigger} title="视频生成" onClose={() => setPanelTrigger(null)}>{expanded ? panel : null}</GenerationPanelDialog>
  </>;
}
