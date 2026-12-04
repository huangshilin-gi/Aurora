'use client';

import { GenerationPointsCost } from '@/components/GenerationPointsCost';
import { getImagePointsCost } from '@/features/points/pricing';

import { ArrowUp, AtSign, CircleAlert, LoaderCircle, Maximize2, Minimize2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import { captureDialogTrigger, type DialogTrigger } from '@/components/ElasticDialog';
import { Iconfont } from '@/components/Iconfont';
import { defaultImageNodeConfig } from '@/components/canvas/node-palette';
import { PromptReferenceEditor } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { GenerationControls } from '@/components/canvas/nodes/shared/GenerationControls';
import styles from '@/components/canvas/nodes/shared/GenerationControls.module.css';
import { ReferenceMediaPicker } from '@/components/canvas/nodes/shared/ReferenceMediaPicker';
import { useNodeReferenceUploads } from '@/features/node-references/use-node-reference-uploads';
import { imageReferenceAccept } from '@/features/node-references/uploads';
import type { PublicImageProviderConfig } from '@/features/image-generation/types';
import type { ImageNodeConfig, WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';
import { getImageReferencePreviewCandidates, getImageReferences, runImageNodeGeneration, syncLinkedPrompt } from '@/features/image-generation/workflow';
import { getLinkedPromptText, getPromptNodeText } from '@/lib/workflow-prompts';
import { maxImageCount } from '@/features/image-generation/count';
import { ImagePresetDialog } from './ImagePresetDialog';
import { GenerationPanelDialog } from '../shared/GenerationPanelDialog';
import { getFixedImagePresetAspectRatio, getImagePresetLabel, getPresetReferencePrompt, isPromptSkillPreset, updatePromptForImagePreset, withImagePresetTag } from '@/features/image-generation/presets';
import { extractMentionedReferenceNames } from '@/features/image-generation/references';

const imagePresetIcon = 'icon-yushewenti4';

export function ImageGenerationToolbar({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  // 只订阅当前图像节点直连的提示词文本；上游节点编辑后预览和下一次生成会立即更新。
  const linkedPrompt = useStore((state) => getLinkedPromptText(id, state.nodes as WorkflowNode[], state.edges as WorkflowEdge[]));
  // 图片可直接连入生图节点，也可先连到提示词节点，再由提示词节点把素材与 @ 引用传入。
  const referenceEdges = useStore((state) => {
    const incoming = state.edges.filter((edge) => edge.target === id);
    const linkedPrompts = new Set(incoming.filter((edge) => state.nodeLookup.get(edge.source)?.data.kind === 'prompt').map((edge) => edge.source));
    return [...incoming, ...state.edges.filter((edge) => linkedPrompts.has(edge.target))] as WorkflowEdge[];
  }, shallow);
  const referenceNodeIds = useMemo(() => new Set([id, ...referenceEdges.map((edge) => edge.source)]), [id, referenceEdges]);
  const referenceNodes = useStore((state) => {
    const nodes = state.nodes as WorkflowNode[];
    const ids = new Set(referenceNodeIds);
    nodes.forEach((node) => {
      if (referenceNodeIds.has(node.id) && node.data.kind === 'storyboard' && node.data.storyboardSourceNodeId) {
        ids.add(node.data.storyboardSourceNodeId);
      }
    });
    return nodes.filter((node) => ids.has(node.id));
  }, shallow);
  const linkedTextNodes = useMemo(() => referenceNodes.filter((node) => node.data.kind === 'prompt').map((node) => ({
    nodeId: node.id, title: node.data.title || '文本', content: getPromptNodeText(node),
  })), [referenceNodes]);
  const connectedMaterials = useMemo(() => getImageReferences(id, referenceNodes, referenceEdges), [id, referenceNodes, referenceEdges]);
  const referencePreviewCandidates = useMemo(() => getImageReferencePreviewCandidates(connectedMaterials, referenceNodes), [connectedMaterials, referenceNodes]);
  const uploads = useNodeReferenceUploads(id, 'image', 16);
  const referenceAssets = data.referenceAssets ?? [];
  const isUploading = referenceAssets.some((asset) => asset.media.uploadStatus === 'uploading');
  const hasUnavailableUploads = referenceAssets.some((asset) => asset.media.uploadStatus);
  const initialConfig = useMemo(() => ({
    ...defaultImageNodeConfig,
    ...data.imageConfig,
    prompt: data.imageConfig?.prompt ?? '',
    model: data.imageConfig?.model ?? defaultImageNodeConfig.model,
  }), [data.imageConfig]);
  const [config, setConfig] = useState<ImageNodeConfig>(initialConfig);
  const normalizedPresetRef = useRef<WorkflowNode['data']['imagePresetId']>(undefined);

  // 关联提示词直接写入节点的可编辑提示词；记录上次同步内容，以便源节点变化时替换旧文本。
  useEffect(() => {
    const previousLinkedPrompt = data.linkedPromptSnapshot ?? '';
    if (linkedPrompt === previousLinkedPrompt || (!linkedPrompt && !previousLinkedPrompt)) return;

    const prompt = syncLinkedPrompt(config.prompt, previousLinkedPrompt, linkedPrompt);
    const nextConfig = { ...config, prompt };
    setConfig(nextConfig);
    flow.updateNodeData(id, {
      imageConfig: nextConfig,
      linkedPromptSnapshot: linkedPrompt,
      body: prompt || '等待输入提示词',
    });
  }, [config, data.linkedPromptSnapshot, flow, id, linkedPrompt]);

  const promptEditorRef = useRef<{ openReferences: () => void }>(null);
  const [presetTrigger, setPresetTrigger] = useState<DialogTrigger | null>(null);
  const [panelTrigger, setPanelTrigger] = useState<DialogTrigger | null>(null);
  const [notice, setNotice] = useState('');
  const [providerConfig, setProviderConfig] = useState<PublicImageProviderConfig | null>(null);
  const [isCheckingProvider, setIsCheckingProvider] = useState(true);
  const [isGenerating, setIsGenerating] = useState(data.imageGenerationStatus === 'generating');

  useEffect(() => {
    let isCurrent = true;
    fetch('/api/image/config', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法读取图像服务配置');
        return response.json() as Promise<PublicImageProviderConfig>;
      })
      .then((result) => {
        if (!isCurrent) return;
        setProviderConfig(result);
        setConfig((current) => ({
          ...current,
          model: result.models.some((model) => model.value === current.model) ? current.model : result.model,
        }));
      })
      .catch(() => { if (isCurrent) setNotice('无法读取图像服务配置，请检查服务端状态后重试。'); })
      .finally(() => { if (isCurrent) setIsCheckingProvider(false); });

    return () => { isCurrent = false; };
  }, []);

  // 生成中关闭面板后重新打开时，同步节点状态，避免按钮停留在加载状态。
  useEffect(() => {
    setIsGenerating(data.imageGenerationStatus === 'generating');
  }, [data.imageGenerationStatus]);

  const updateConfig = <K extends keyof ImageNodeConfig>(key: K, value: ImageNodeConfig[K]) => {
    const next = { ...config, [key]: value };
    setConfig(next);
    flow.updateNodeData(id, { imageConfig: next, ...(key === 'prompt' ? { body: String(value) || '等待输入提示词' } : {}) });
    setNotice('');
  };

  const updatePreset = (presetId: WorkflowNode['data']['imagePresetId'], sourcePrompt = config.prompt) => {
    const prompt = updatePromptForImagePreset(sourcePrompt, data.imagePresetId, presetId);
    const nextConfig = { ...config, prompt, aspectRatio: getFixedImagePresetAspectRatio(presetId) ?? config.aspectRatio };
    setConfig(nextConfig);
    flow.updateNodeData(id, { imagePresetId: presetId, imageConfig: nextConfig, body: prompt || '等待输入提示词' });
    setNotice('');
  };

  useEffect(() => {
    if (normalizedPresetRef.current === data.imagePresetId) return;
    normalizedPresetRef.current = data.imagePresetId;
    const usesPromptSkill = isPromptSkillPreset(data.imagePresetId);
    if (!usesPromptSkill) return;
    const prompt = withImagePresetTag(config.prompt, data.imagePresetId);
    const aspectRatio = getFixedImagePresetAspectRatio(data.imagePresetId) ?? config.aspectRatio;
    if (prompt === config.prompt && aspectRatio === config.aspectRatio) return;
    const nextConfig = { ...config, prompt, aspectRatio };
    setConfig(nextConfig);
    flow.updateNodeData(id, { imageConfig: nextConfig, body: prompt });
  }, [config, data.imagePresetId, flow, id]);

  const handleGenerate = async () => {
    if (isGenerating) return;
    const requestedCount = config.count;
    setNotice('正在生成图像，请稍候…');
    setIsGenerating(true);
    try {
      const images = await runImageNodeGeneration(id, flow, { config });
      const actual = images.length;
      if (requestedCount > 1) {
        setNotice(actual === requestedCount ? actual + ' 张图片已拆分为独立节点并自动编组。'
          : '本次返回 ' + actual + ' / ' + requestedCount + ' 张图片，可在空节点中补生成。');
      } else {
        setNotice(actual === requestedCount ? actual + ' 张图片已生成，并显示在画布节点中。'
          : '本次返回 ' + actual + ' / ' + requestedCount + ' 张图片，已保留所有结果。');
      }
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : '图像生成失败，请稍后重试。');
    } finally {
      setIsGenerating(false);
    }
  };
  const hasRequiredPresetReferences = !isPromptSkillPreset(data.imagePresetId)
    || extractMentionedReferenceNames(config.prompt).length > 0;
  const fixedAspectRatio = getFixedImagePresetAspectRatio(data.imagePresetId);
  const displayedAspectRatio = fixedAspectRatio ?? config.aspectRatio;
  const expanded = panelTrigger !== null;

  const panel = (
      <>
        <form data-node-config-panel className={`nodrag nowheel ${styles.panel} ${expanded ? styles.panelExpanded : ''}`} onKeyDown={(event) => event.stopPropagation()}
          onSubmit={(event) => { event.preventDefault(); handleGenerate(); }}>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <ReferenceMediaPicker candidates={referencePreviewCandidates} textNodes={linkedTextNodes} uploads={referenceAssets} accept={imageReferenceAccept} label="上传参考图片" disabled={isGenerating}
                isUploading={isUploading} error={uploads.error} onUpload={uploads.upload} onRemove={(referenceId) => {
                  const prompt = uploads.remove(referenceId);
                  if (prompt !== undefined) setConfig((current) => ({ ...current, prompt }));
                }} />
            </div>
            <button type="button" aria-haspopup="dialog" disabled={isGenerating}
              className="nodrag nopan mt-1 inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[10px] bg-white/[.05] px-2.5 text-xs font-medium text-ink transition-colors hover:bg-white/[.1] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 disabled:cursor-default disabled:opacity-50 motion-reduce:transition-none"
              onClick={(event) => setPresetTrigger(captureDialogTrigger(event.currentTarget))}>
              <Iconfont name={imagePresetIcon} size={16} />
              <span>预设</span>
            </button>
            <button type="button" data-generation-panel-trigger={id} data-generation-panel-collapse={expanded ? '' : undefined}
              onClick={(event) => {
                if (expanded) setPanelTrigger(null);
                else setPanelTrigger(captureDialogTrigger(event.currentTarget));
              }}
              className="nodrag nopan mt-1 grid size-9 shrink-0 place-items-center rounded-[10px] text-secondary transition-colors hover:bg-white/[.08] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              aria-label={expanded ? '收起生图面板' : '展开生图面板'} title={expanded ? '收起面板' : '展开面板'} aria-expanded={expanded}>
              {expanded ? <Minimize2 size={17} aria-hidden="true" /> : <Maximize2 size={17} aria-hidden="true" />}
            </button>
          </div>
          <PromptReferenceEditor
            ref={promptEditorRef}
            integrated
            value={config.prompt}
            candidates={connectedMaterials}
            onChange={(value, fixedPrefixPresent) => {
              if (isPromptSkillPreset(data.imagePresetId) && !fixedPrefixPresent) updatePreset(undefined, value);
              else updateConfig('prompt', value);
            }}
            disabled={isGenerating}
            expanded={expanded}
            ariaLabel="图像生成提示词"
            placeholder="上传参考图、输入文字或 @ 素材，描述你想生成的图片"
            fixedPrefix={getImagePresetLabel(data.imagePresetId)}
            fixedPrefixIcon={imagePresetIcon}
            emptyHint="没有匹配的参考图片，可点击 ＋ 上传或连接素材节点"
          />
          <div className={styles.footer}>
            <GenerationControls
              disabled={isGenerating}
              loading={isCheckingProvider}
              model={{ value: config.model, options: providerConfig?.models ?? [{ label: 'GPT Image 2', value: 'gpt-image-2' }],
                onChange: (value) => updateConfig('model', value), description: providerConfig?.models.find((model) => model.value === config.model)?.providerLabel }}
              summary={[displayedAspectRatio, config.size, `${config.count}张`]}
              groups={[
                ...(!fixedAspectRatio ? [{ label: '画面比例', kind: 'ratio' as const, value: config.aspectRatio,
                  options: ['1:1', '3:4', '16:9', '4:3', '9:16', '2:3', '3:2', '21:9', '2:1'].map((value) => ({ label: value, value })),
                  onChange: (value: string) => updateConfig('aspectRatio', value as ImageNodeConfig['aspectRatio']) }] : []),
                { label: '分辨率', value: config.size, options: ['1K', '2K', '4K'].map((value) => ({ label: value, value })),
                  onChange: (value) => updateConfig('size', value) },
                { label: '选择生成数量', value: String(config.count),
                  options: Array.from({ length: maxImageCount }, (_, index) => ({ label: String(index + 1), value: String(index + 1) })),
                  onChange: (value) => updateConfig('count', Number(value)) },
              ]}
            />
            <button type="button" className={styles.referenceButton} aria-label="引用参考素材" title="引用参考素材" disabled={isGenerating}
              onMouseDown={(event) => event.preventDefault()} onClick={() => promptEditorRef.current?.openReferences()}><AtSign size={19} aria-hidden="true" /></button>
            <GenerationPointsCost points={getImagePointsCost(config.model, config.count)} />
            <button type="submit" className={styles.generateButton} aria-label={isGenerating ? '正在生成图像' : '生成图像'} title={isGenerating ? '正在生成图像' : '生成图像'} disabled={!config.prompt.trim() || !hasRequiredPresetReferences || isGenerating || hasUnavailableUploads}>
              {isGenerating ? <LoaderCircle className="animate-spin" size={19} aria-hidden="true" /> : <ArrowUp size={21} aria-hidden="true" />}
            </button>
          </div>
          {!isCheckingProvider && providerConfig && !providerConfig.apiKeyConfigured ? <p className="mt-2 text-[11px] text-danger" role="status">请先配置图像服务后再生成。</p> : null}
          {notice ? <div className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-secondary" role="status"><CircleAlert className="mt-0.5 shrink-0" size={13} />{notice}</div> : null}
        </form>
        <ImagePresetDialog trigger={presetTrigger} selectedId={data.imagePresetId} disabled={isGenerating}
          onConfirm={updatePreset} onClose={() => setPresetTrigger(null)} />
      </>
  );

  return <>
    <NodeToolbar position={Position.Bottom} offset={22} align="center" className="nodrag nopan !z-50 w-[min(730px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">{expanded ? null : panel}</NodeToolbar>
    <GenerationPanelDialog trigger={panelTrigger} title="图片生成" onClose={() => setPanelTrigger(null)}>{expanded ? panel : null}</GenerationPanelDialog>
  </>;
}
