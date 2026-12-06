'use client';

import { GenerationPointsCost } from '@/components/GenerationPointsCost';
import { fetchWithPointsUpdate } from '@/features/points/balance';
import { getImagePointsCost } from '@/features/points/pricing';

import { AlertTriangle, ArrowRight, LoaderCircle, Orbit } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { NodeToolbar, Position, useReactFlow, useStore } from '@xyflow/react';
import { shallow } from 'zustand/shallow';
import { ConfigSelect } from '@/components/canvas/nodes/shared/ConfigSelect';
import { PromptReferenceEditor, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { defaultImageNodeConfig } from '@/components/canvas/node-palette';
import { panoramaBasePrompt } from '@/features/image-generation/panorama-prompt';
import { createUniqueReferenceName, extractMentionedReferenceNames, getSupportedImageMimeType, referenceNamePattern } from '@/features/image-generation/references';
import type { PublicImageProviderConfig } from '@/features/image-generation/types';
import type { ImageNodeConfig, WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';

const maxReferenceCount = 16;
const maxReferenceImageBytes = 20 * 1024 * 1024;
const maxTotalImageBytes = 50 * 1024 * 1024;

export function PanoramaGenerationToolbar({ id, data }: { id: string; data: WorkflowNode['data'] }) {
  const flow = useReactFlow<WorkflowNode>();
  const connectedNodes = useStore((state) => {
    const sourceIds = new Set(state.edges.filter((edge) => edge.target === id).map((edge) => edge.source));
    return (state.nodes as WorkflowNode[]).filter((node) => sourceIds.has(node.id)
      && ['material', 'image', 'draw', 'panorama'].includes(node.data.kind)
      && node.data.media?.kind === 'image');
  }, shallow);
  const candidates = useMemo<PromptReferenceCandidate[]>(() => connectedNodes.flatMap((node) => {
    const media = node.data.media;
    if (media?.kind !== 'image') return [];
    const referenceName = node.data.referenceName?.trim()
      || (node.data.kind === 'image' ? `图像-${node.id.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(-24)}` : '');
    const mimeType = getSupportedImageMimeType(media.mimeType, media.name) ?? '';
    return [{
      nodeId: node.id,
      referenceName,
      fileName: media.name,
      mediaKind: 'image',
      mimeType,
      url: media.url,
      storageUrl: media.storageUrl,
      canReference: Boolean(mimeType && referenceName && referenceNamePattern.test(referenceName)),
    }];
  }), [connectedNodes]);
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const candidate of candidates) {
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
  const initialConfig = useMemo<ImageNodeConfig>(() => ({
    ...defaultImageNodeConfig,
    ...data.imageConfig,
    aspectRatio: '2:1',
  }), [data.imageConfig]);
  const [config, setConfig] = useState(initialConfig);
  const [useBuiltInPrompt, setUseBuiltInPrompt] = useState(data.panoramaUseBuiltInPrompt ?? true);
  const [providerConfig, setProviderConfig] = useState<PublicImageProviderConfig | null>(null);
  const [isCheckingProvider, setIsCheckingProvider] = useState(true);
  const [isGenerating, setIsGenerating] = useState(data.imageGenerationStatus === 'generating');
  const [notice, setNotice] = useState('');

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
        setConfig((current) => ({ ...current, model: result.models.some((model) => model.value === current.model) ? current.model : result.model }));
      })
      .catch(() => { if (isCurrent) setNotice('无法读取图像服务配置，请检查服务端状态后重试。'); })
      .finally(() => { if (isCurrent) setIsCheckingProvider(false); });
    return () => { isCurrent = false; };
  }, []);

  useEffect(() => {
    setIsGenerating(data.imageGenerationStatus === 'generating');
  }, [data.imageGenerationStatus]);

  useEffect(() => {
    if (!data.referenceName) {
      const existingNames = flow.getNodes().filter((node) => node.id !== id && node.data.referenceName).map((node) => node.data.referenceName ?? '');
      flow.updateNodeData(id, { referenceName: createUniqueReferenceName('全景图', existingNames) });
    }
  }, [data.referenceName, flow, id]);

  const updatePrompt = (prompt: string) => {
    const next = { ...config, prompt };
    setConfig(next);
    flow.updateNodeData(id, { imageConfig: next });
    setNotice('');
  };

  const updateConfig = (key: 'size' | 'model', value: string) => {
    const next = { ...config, [key]: value };
    setConfig(next);
    flow.updateNodeData(id, { imageConfig: next });
  };

  const updateBuiltInPrompt = (enabled: boolean) => {
    setUseBuiltInPrompt(enabled);
    flow.updateNodeData(id, { panoramaUseBuiltInPrompt: enabled });
  };

  const handleGenerate = async () => {
    if (isGenerating) return;
    if (!providerConfig?.supported) {
      setNotice(isCheckingProvider ? '正在读取图像服务配置，请稍后重试。' : '当前图像服务不可用，请检查服务端配置。');
      return;
    }
    if (!providerConfig.apiKeyConfigured) {
      setNotice('图片 API 尚未配置，请检查服务端环境变量。');
      return;
    }
    const invalidCandidate = referenceCandidates.find((candidate) => !candidate.canReference);
    if (invalidCandidate) {
      setNotice(`素材“${invalidCandidate.fileName}”缺少有效引用名或格式不支持，请设置引用名并使用 PNG、JPEG 或 WebP。`);
      return;
    }
    if (duplicateNames.length) {
      setNotice(`连接的素材中存在重复引用名 @${duplicateNames[0]}，请先修改为唯一名称。`);
      return;
    }
    if (referenceCandidates.length > maxReferenceCount) {
      setNotice(`最多连接 ${maxReferenceCount} 张参考图，请减少连接数量后重试。`);
      return;
    }
    const referenceNames = referenceCandidates.map((candidate) => candidate.referenceName);
    const userPrompt = config.prompt.trim();
    const mentionedNames = extractMentionedReferenceNames(userPrompt);
    const missingName = mentionedNames.find((name) => !referenceCandidates.some((candidate) => candidate.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase()));
    if (missingName) {
      setNotice(`找不到 @${missingName} 对应的已连接参考图。`);
      return;
    }
    if (!userPrompt && !referenceNames.length) {
      setNotice('请连接至少一张参考图片，或输入你希望生成的全景场景描述。');
      return;
    }

    const orderedCandidates = [
      ...mentionedNames.map((name) => referenceCandidates.find((candidate) => candidate.referenceName.toLocaleLowerCase() === name.toLocaleLowerCase())!),
      ...referenceCandidates.filter((candidate) => !mentionedNames.some((name) => name.toLocaleLowerCase() === candidate.referenceName.toLocaleLowerCase())),
    ];
    const orderedReferenceNames = orderedCandidates.map((candidate) => candidate.referenceName);

    const referenceInstruction = orderedReferenceNames.length
      ? `\n\n已连接参考图：${orderedReferenceNames.map((name) => `@${name}`).join('、')}。请综合这些参考图生成全景场景，并尽可能保持它们共同呈现的空间与主体一致。`
      : '';
    const prompt = [useBuiltInPrompt ? panoramaBasePrompt : '', userPrompt ? `用户补充要求：\n${userPrompt}` : '', referenceInstruction]
      .filter(Boolean)
      .join('\n\n');
    if (prompt.length > 32_000) {
      setNotice('提示词长度超过 32,000 个字符，请精简后再试。');
      return;
    }

    setIsGenerating(true);
    setNotice('正在生成全景图…');
    flow.updateNodeData(id, { imageConfig: { ...config, aspectRatio: '2:1' }, panoramaUseBuiltInPrompt: useBuiltInPrompt, imageGenerationStatus: 'generating', imageError: undefined });
    try {
      const uploads = await Promise.all(orderedCandidates.map(async (candidate) => {
        if (candidate.storageUrl) return { candidate, remoteUrl: candidate.storageUrl, blob: undefined as Blob | undefined };
        const response = await fetch(candidate.url);
        if (!response.ok) throw new Error(`无法读取参考图片：${candidate.fileName}`);
        const blob = await response.blob();
        if (blob.size > maxReferenceImageBytes) throw new Error(`单张参考图不能超过 20 MB：${candidate.fileName}`);
        return { candidate, remoteUrl: undefined as string | undefined, blob: new Blob([blob], { type: candidate.mimeType }) as Blob | undefined };
      }));
      if (uploads.reduce((total, upload) => total + (upload.blob?.size ?? 0), 0) > maxTotalImageBytes) {
        throw new Error('参考图片总大小不能超过 50 MB。');
      }
      const formData = new FormData();
      formData.set('prompt', prompt);
      formData.set('aspectRatio', '2:1');
      formData.set('size', config.size);
      formData.set('model', config.model);
      formData.set('referenceNames', JSON.stringify(orderedReferenceNames));
      formData.set('referenceUrls', JSON.stringify(uploads.map((upload) => upload.remoteUrl ?? null)));
      uploads.forEach(({ candidate, blob }) => {
        if (!blob) return;
        const extension = candidate.mimeType === 'image/jpeg' ? '.jpg' : candidate.mimeType === 'image/webp' ? '.webp' : '.png';
        formData.append('images', blob, `${candidate.referenceName}${extension}`);
      });

      const response = await fetchWithPointsUpdate('/api/image/generate', { method: 'POST', body: formData });
      const result = await response.json() as { image?: { mimeType: string; name: string; url: string }; error?: string };
      if (!response.ok || !result.image?.url) throw new Error(result.error || '全景图生成失败，请稍后重试。');
      const media: WorkflowMediaAsset = {
        name: result.image.name,
        mimeType: result.image.mimeType,
        url: result.image.url,
        storageUrl: result.image.url,
        kind: 'image',
      };
      const currentReferenceName = data.referenceName || createUniqueReferenceName('全景图', flow.getNodes().filter((node) => node.id !== id && node.data.referenceName).map((node) => node.data.referenceName ?? ''));
      flow.updateNodeData(id, { imageConfig: { ...config, aspectRatio: '2:1' }, panoramaUseBuiltInPrompt: useBuiltInPrompt, media, referenceName: currentReferenceName, imageGenerationStatus: 'succeeded', imageError: undefined,
        generationId: crypto.randomUUID(), generatedAt: Date.now() });
      setNotice('全景图已生成。可拖动图片预览，或连接其他节点继续使用。');
    } catch (error) {
      const message = error instanceof Error ? error.message : '全景图生成失败，请稍后重试。';
      flow.updateNodeData(id, { imageGenerationStatus: 'failed', imageError: message });
      setNotice(message);
    } finally {
      setIsGenerating(false);
    }
  };

  const providerReady = Boolean(providerConfig?.supported && providerConfig.apiKeyConfigured);
  const modelProviderLabel = providerConfig?.models.find((model) => model.value === config.model)?.providerLabel;

  return (
    <NodeToolbar position={Position.Bottom} offset={22} align="center" className="nodrag nopan !z-50 w-[min(690px,calc(100vw-32px))] max-w-[calc(100%_-_48px)]">
      <form data-node-config-panel className="nodrag nowheel max-h-[calc(100vh-220px)] overflow-y-auto rounded-[24px] border border-white/[.16] bg-panel/95 p-5 shadow-[0_18px_60px_rgba(0,0,0,.42)] backdrop-blur-xl" onSubmit={(event) => { event.preventDefault(); void handleGenerate(); }}>
        <div className="mb-3 rounded-[11px] border border-white/[.11] bg-white/[.035] px-3 py-2.5">
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="text-[10px] font-medium tracking-[.06em] text-muted">参考图片</span>
            <span className="text-[10px] text-muted">连接的图片都会用于生成</span>
          </div>
          {referenceCandidates.length ? (
            <div className="flex flex-wrap gap-2">
              {referenceCandidates.map((candidate) => <div key={candidate.nodeId} className="inline-flex max-w-full items-center gap-1.5 rounded-[8px] border border-white/[.15] bg-black/25 px-1.5 py-1" title={candidate.fileName}>
                <img className="h-7 w-7 shrink-0 rounded-[5px] object-cover" src={getImagePreviewUrl(candidate)} alt="" />
                <span className="max-w-[150px] truncate text-[11px] text-[#e7e7e7]">@{candidate.referenceName}</span>
              </div>)}
            </div>
          ) : <p className="m-0 text-[10px] leading-5 text-muted">连接图片素材或生图节点作为场景参考；也可以不连接图片，直接描述场景生成。</p>}
        </div>

        <label className="mb-3 flex cursor-pointer items-start gap-2 rounded-[10px] border border-white/[.1] bg-black/20 px-3 py-2.5">
          <input className="mt-0.5 accent-white" type="checkbox" checked={useBuiltInPrompt} onChange={(event) => updateBuiltInPrompt(event.target.checked)} />
          <span><span className="block text-[11px] font-medium text-[#e7e7e7]">使用通用全景提示词</span><span className="mt-0.5 block text-[10px] leading-4 text-muted">约束场景一致性、空间延展和左右边缘衔接；可关闭以完全自定义。</span></span>
        </label>

        <label className="block">
          <span className="mb-1.5 block text-[10px] font-medium tracking-[.08em] text-muted">场景补充提示词</span>
          <PromptReferenceEditor value={config.prompt} candidates={referenceCandidates} onChange={updatePrompt} disabled={isGenerating} ariaLabel="全景生成补充提示词" placeholder="例如：保持原木色家具，将窗外延展为傍晚海边景色…" />
        </label>

        <div className="mt-3 grid grid-cols-3 gap-2.5 max-[650px]:grid-cols-2">
          <ConfigSelect label="全景比例" value="2:1" disabled options={[{ label: '2:1 等距柱状投影', value: '2:1' }]} onChange={() => {}} />
          <ConfigSelect label="质量" value={config.size} disabled={isGenerating} options={[{ label: '1K', value: '1K' }, { label: '2K', value: '2K' }, { label: '4K', value: '4K' }]} onChange={(value) => updateConfig('size', value)} />
          <ConfigSelect label="模型" value={config.model} disabled={isGenerating} options={providerConfig?.models ?? [{ label: 'GPT Image 2', value: 'gpt-image-2' }]} onChange={(value) => updateConfig('model', value)} />
        </div>

        <div className="mt-4 flex items-start gap-2 rounded-[10px] border border-amber-200/15 bg-amber-100/[.045] px-3 py-2.5 text-[10px] leading-[1.6] text-[#d8d0bd]">
          <AlertTriangle className="mt-0.5 shrink-0 text-amber-100/70" size={13} />
          <span>当前图像模型只接收 2:1 画幅和文字指令，不能保证球面几何准确或左右边缘完全无缝。生成结果适合先预览效果，正式 VR 全景建议再接入专用全景模型验证。</span>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/[.08] pt-3">
          <span className="text-[10px] text-muted" role="status">{isCheckingProvider ? '正在检查图像服务…' : providerReady ? `${modelProviderLabel ? `${modelProviderLabel} · ` : ''}2:1 全景输出` : '请先配置图像服务'}</span>
          <div className="ml-auto flex items-center gap-2">
            <GenerationPointsCost points={getImagePointsCost(config.model, 1)} />
            <button type="submit" className="nodrag flex h-10 shrink-0 items-center gap-2 rounded-[12px] border border-white/[.08] bg-white/10 px-4 text-xs font-semibold text-white transition hover:bg-white/15 disabled:cursor-wait disabled:opacity-50" disabled={isGenerating || !providerReady}>
            {isGenerating ? <LoaderCircle className="animate-spin" size={16} /> : <ArrowRight size={16} />}
            {isGenerating ? '生成中…' : '生成全景图'}
            </button>
          </div>
        </div>
        {notice ? <div className="mt-3 rounded-[9px] border border-white/[.12] bg-white/[.05] px-3 py-2 text-[11px] text-[#e1e4e6]" role="status">{notice}</div> : null}
      </form>
    </NodeToolbar>
  );
}
