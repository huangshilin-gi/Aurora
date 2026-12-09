'use client';

import { GenerationPointsCost } from '@/components/GenerationPointsCost';
import { getImagePointsCost, getVideoPointsCost } from '@/features/points/pricing';

import { ArrowUp, AtSign, ChevronDown, LoaderCircle, Plus, Video, X } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { defaultImageNodeConfig, defaultVideoNodeConfig } from '@/components/canvas/node-palette';
import { useElasticPopover } from '@/components/elastic-dialog-motion';
import { GenerationOptions, type GenerationOptionGroup } from '@/components/canvas/nodes/shared/GenerationControls';
import { PromptReferenceEditor, type PromptReferenceEditorHandle } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import { getImageReferences, runImageNodeGeneration } from '@/features/image-generation/workflow';
import { maxImageCount } from '@/features/image-generation/count';
import { getVideoReferences } from '@/features/video-generation/references';
import { runVideoNodeGeneration } from '@/features/video-generation/workflow';
import { getVideoModelProfile } from '@/features/video-generation/models';
import { isVideoGenerationEnabled } from '@/features/video-generation/availability';
import type { PublicImageProviderConfig } from '@/features/image-generation/types';
import type { PublicVideoProviderConfig } from '@/features/video-generation/types';
import { imageReferenceAccept, videoReferenceAccept } from '@/features/node-references/uploads';
import { useReferenceUploads } from '@/features/node-references/use-node-reference-uploads';
import { getImagePreviewUrl } from '@/lib/media-url';
import { createCreationGeneration } from './creation-records';
import styles from './CreationComposer.module.css';
import type { CreationFlow } from './use-creation-flow';
import type { WorkflowNode, ImageNodeConfig, VideoNodeConfig } from '@/lib/workflow-types';

type CreationKind = 'image' | 'video';

type ComposerProps = { flow: CreationFlow; node: WorkflowNode };

function ComposerModelSelect({ value, disabled, onChange, options }: {
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
  options: Array<{ label: string; value: string }>;
}) {
  return (
    <label className="relative inline-flex max-w-full min-w-0 items-center rounded-[10px] bg-white/[.045] text-[13px] text-[#e8e8e8] transition-colors hover:bg-white/[.09]">
      <select aria-label="图像模型" value={value} disabled={disabled} onChange={(event) => onChange(event.currentTarget.value)}
        className="min-h-11 min-w-0 max-w-full cursor-pointer appearance-none truncate rounded-[10px] bg-transparent pr-7 pl-3 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-50">
        {options.map((option) => <option key={option.value} value={option.value} className="bg-[#222222] text-white">{option.label}</option>)}
      </select>
      <ChevronDown size={13} aria-hidden="true" className="pointer-events-none absolute right-2 text-[#a5a5a5]" />
    </label>
  );
}

function ComposerSettings({ groups, summary, disabled }: {
  groups: GenerationOptionGroup[];
  summary: string[];
  disabled: boolean;
}) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const isOpen = open && !disabled;

  useLayoutEffect(() => {
    if (!isOpen) return;
    const panel = panelRef.current;
    panel?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    panel?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });

    const closeOnOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };

    document.addEventListener('pointerdown', closeOnOutsidePress, true);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress, true);
  }, [isOpen]);
  const panelPresent = useElasticPopover(isOpen, true, panelRef, triggerRef);

  return (
    <div ref={rootRef} className="contents" onKeyDownCapture={(event) => {
      if (event.key !== 'Escape' || !isOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }} onBlur={(event) => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button ref={triggerRef} type="button" disabled={disabled}
        aria-label={`生成参数：${summary.join('，')}`} aria-expanded={isOpen} aria-haspopup="dialog" aria-controls={isOpen ? id : undefined}
        onClick={() => setOpen((current) => !current)}
        className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-[10px] bg-white/[.045] px-3 text-[13px] text-[#e8e8e8] tabular-nums transition-colors hover:bg-white/[.09] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white aria-expanded:bg-white/10 disabled:cursor-default disabled:opacity-50 motion-reduce:transition-none">
        <span>{summary.join(' · ')}</span>
        <ChevronDown size={14} aria-hidden="true" className="text-[#bcbcbc]" />
      </button>
      {panelPresent ? (
        <div ref={panelRef} id={id} role="dialog" aria-label="生成参数" inert={!isOpen}
          className="absolute top-full left-0 z-20 mt-2.5 max-h-[65dvh] w-full max-w-[560px] overflow-y-auto overscroll-contain rounded-[20px] bg-[#262626] p-3.5 text-ink shadow-[0_14px_40px_rgba(0,0,0,.4)] sm:p-5">
          <GenerationOptions groups={groups} />
        </div>
      ) : null}
    </div>
  );
}

function ComposerReferences({ kind, assets, disabled, error, onUpload, onRemove }: {
  kind: CreationKind;
  assets: NonNullable<WorkflowNode['data']['referenceAssets']>;
  disabled: boolean;
  error: string;
  onUpload: (files: File[]) => void;
  onRemove: (id: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const accept = kind === 'image' ? imageReferenceAccept : videoReferenceAccept;
  const label = kind === 'image' ? '上传参考图片' : '上传视频参考素材';
  const hasAssets = assets.length > 0;
  const isUploading = assets.some((asset) => asset.media.uploadStatus === 'uploading');
  const uploadError = error || assets.find((asset) => asset.media.uploadStatus === 'failed')?.media.uploadError;

  useEffect(() => {
    if (!expanded) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setExpanded(false);
    };
    document.addEventListener('pointerdown', closeOnOutsidePress);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress);
  }, [expanded]);

  return (
    <div ref={rootRef} className={styles.references} data-filled={hasAssets} data-expanded={hasAssets && expanded}>
      <input ref={inputRef} type="file" multiple accept={accept} className="hidden" aria-label={label} disabled={disabled || isUploading}
        onChange={(event) => { const files = Array.from(event.currentTarget.files ?? []); event.currentTarget.value = ''; onUpload(files); }} />
      <div className={`${styles.track} canvas-hover-scrollbar`} role="group" aria-label="参考素材" style={{ '--asset-count': assets.length } as CSSProperties}>
        {assets.map((asset, index) => {
          const media = asset.media;
          const depth = Math.min(assets.length - index - 1, 2);
          return (
            <figure key={asset.id} className={styles.photo} title={`@${asset.referenceName} · ${media.name}`}
              style={{ '--index': index, '--stack-left': `${[12, 7, 17][depth]}px`, '--stack-angle': ['4deg', '-9deg', '10deg'][depth] } as CSSProperties}>
              {media.uploadStatus === 'uploading' ? <div className={styles.photoStatus}><LoaderCircle size={18} className="animate-spin" aria-label="正在上传" /></div>
                : media.uploadStatus === 'failed' ? <div className={`${styles.photoStatus} text-[10px]`}>上传失败</div>
                  : media.kind === 'image' ? <img src={getImagePreviewUrl(media)} alt={media.name} className={styles.photoImage} />
                    : media.kind === 'video' ? media.posterUrl ? <img src={getImagePreviewUrl(media.posterUrl)} alt={media.name} className={styles.photoImage} />
                      : <span className={`${styles.photoImage} grid place-items-center text-secondary`}><Video size={24} aria-hidden="true" /></span>
                      : <div className={`${styles.photoStatus} text-[10px]`}>{media.kind === 'audio' ? '音频' : '文件'}</div>}
              <button type="button" disabled={disabled} onClick={() => {
                onRemove(asset.id);
                if (assets.length === 1) setExpanded(false);
              }} aria-label={`删除 ${asset.referenceName}`} title={`删除 ${asset.referenceName}`} className={styles.removeButton}>
                <X size={13} aria-hidden="true" />
              </button>
            </figure>
          );
        })}
        {hasAssets && !expanded ? (
          <button type="button" className={styles.touchExpand} aria-label="展开参考素材" onClick={() => setExpanded(true)} />
        ) : null}
        <button type="button" onClick={() => inputRef.current?.click()} aria-label={label} title={label} disabled={disabled || isUploading}
          className={styles.addButton}>
          {isUploading ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Plus size={19} strokeWidth={1.6} aria-hidden="true" />}
        </button>
      </div>
      {uploadError ? <p role="alert" className="mx-1 mt-1 text-[12px] leading-5 text-[#e5a9a9]">{uploadError}</p> : null}
    </div>
  );
}

function ComposerSurface({ children, onSubmit }: { children: ReactNode; onSubmit: (event: FormEvent<HTMLFormElement>) => void }) {
  return (
    <form onSubmit={onSubmit} className="@container w-full rounded-[24px] border border-[#ffffff14] bg-[linear-gradient(180deg,#111111_0%,#191919_52%,#222222_100%)] p-3.5 sm:p-6 lg:px-7">
      {children}
    </form>
  );
}

function ComposerActions({ disabled, loading, label, points }: {
  disabled: boolean; loading: boolean; label: string; points: number | undefined;
}) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-2">
      <GenerationPointsCost points={points} />
      <button type="submit" aria-label={loading ? `正在生成${label}` : `生成${label}`} title={loading ? `正在生成${label}` : `生成${label}`} disabled={disabled || loading}
        className="grid size-11 place-items-center rounded-full bg-[#ededed] text-[#181818] transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:bg-white/[.12] disabled:text-[#858585]">
        {loading ? <LoaderCircle size={19} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={22} aria-hidden="true" />}
      </button>
    </div>
  );
}

function ReferenceMentionButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <button type="button" className="grid size-11 shrink-0 place-items-center rounded-[10px] text-[#c9c9c9] transition-colors hover:bg-white/[.07] hover:text-white focus-visible:outline-2 focus-visible:outline-white disabled:opacity-45"
      aria-label="引用参考素材" title="引用参考素材" disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      <AtSign size={19} aria-hidden="true" />
    </button>
  );
}

function ImageCreationComposer({ flow, node }: ComposerProps) {
  const { id } = node;
  const [provider, setProvider] = useState<PublicImageProviderConfig | null>(null);
  const [isLoadingProvider, setIsLoadingProvider] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const promptRef = useRef<PromptReferenceEditorHandle>(null);
  const draft = { ...defaultImageNodeConfig, ...node.data.imageConfig };
  const config: ImageNodeConfig = {
    ...draft,
    model: provider && !provider.models.some((model) => model.value === draft.model) ? provider.model : draft.model,
  };
  const assets = node.data.referenceAssets ?? [];
  const uploads = useReferenceUploads(flow, id, 'image', 16);
  const isGenerating = node.data.imageGenerationStatus === 'generating';
  const isBusy = isSubmitting || isGenerating;
  const candidates = useMemo(() => getImageReferences(id, [node], []), [id, node]);
  const hasUnavailableUploads = assets.some((asset) => Boolean(asset.media.uploadStatus));
  const providerReady = Boolean(provider?.supported && provider.apiKeyConfigured);
  const canGenerate = Boolean(config.prompt.trim()) && !hasUnavailableUploads && providerReady;

  useEffect(() => {
    let current = true;
    fetch('/api/image/config', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法读取图像服务配置。');
        return response.json() as Promise<PublicImageProviderConfig>;
      })
      .then((result) => { if (current) setProvider(result); })
      .catch((error: unknown) => { if (current) setNotice(error instanceof Error ? error.message : '无法读取图像服务配置。'); })
      .finally(() => { if (current) setIsLoadingProvider(false); });
    return () => { current = false; };
  }, []);

  const updateConfig = <Key extends keyof ImageNodeConfig>(key: Key, value: ImageNodeConfig[Key]) => {
    const next = { ...config, [key]: value };
    flow.updateNodeData(id, { imageConfig: next, ...(key === 'prompt' ? { body: String(value) || '等待输入提示词' } : {}) });
    setNotice('');
  };

  const handleGenerate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canGenerate || isBusy || flow.getNode(id)?.data.imageGenerationStatus === 'generating') return;
    flow.updateNodeData(id, { creationRecordId: undefined, media: undefined, generatedImages: undefined, generationId: undefined, generatedAt: undefined });
    setIsSubmitting(true);
    setNotice('正在准备图片生成…');
    try {
      const generated = await runImageNodeGeneration(id, flow, { config, beforeSubmit: async () => {
        const current = flow.getNode(id);
        if (!current) throw new Error('图片生成面板已关闭。');
        const creationRecordId = await createCreationGeneration({ ...current, data: { ...current.data, body: config.prompt } });
        flow.updateNodeData(id, { creationRecordId });
      } });
      setNotice(generated.length === config.count ? `${generated.length} 张图片已生成。` : `本次返回 ${generated.length} / ${config.count} 张图片。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '图片生成失败，请稍后重试。');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ComposerSurface onSubmit={handleGenerate}>
      <div className="flex flex-col gap-2 @md:min-h-32 @md:flex-row @md:gap-4">
        <ComposerReferences kind="image" assets={assets} disabled={isBusy} error={uploads.error} onUpload={uploads.upload} onRemove={uploads.remove} />
        <div className="min-w-0 flex-1 px-3 [&_[contenteditable]]:text-sm">
          <PromptReferenceEditor ref={promptRef} integrated value={config.prompt} candidates={candidates}
            onChange={(value) => updateConfig('prompt', value)}
            disabled={isBusy} ariaLabel="图像生成提示词" placeholder="描述你想生成的图片，或用 @ 引用上传的素材" emptyHint="请上传参考图片后再引用" />
        </div>
      </div>

      <div className="relative mt-3 flex flex-wrap items-center gap-2">
        <ComposerModelSelect value={config.model} disabled={isBusy || isLoadingProvider} onChange={(value) => updateConfig('model', value)}
          options={provider?.models ?? [{ label: config.model || '图像模型', value: config.model || 'gpt-image-2' }]} />
        <ComposerSettings disabled={isBusy} summary={[config.aspectRatio, config.size, `${config.count}张`]} groups={[
          { label: '画面比例', kind: 'ratio', value: config.aspectRatio,
            options: ['1:1', '3:4', '16:9', '4:3', '9:16', '2:3', '3:2', '21:9', '2:1'].map((value) => ({ label: value, value })),
            onChange: (value) => updateConfig('aspectRatio', value) },
          { label: '分辨率', value: config.size,
            options: ['1K', '2K', '4K'].map((value) => ({ label: value, value })),
            onChange: (value) => updateConfig('size', value) },
          { label: '选择生成数量', value: String(config.count),
            options: Array.from({ length: maxImageCount }, (_, index) => {
              const value = String(index + 1);
              return { label: value, value };
            }),
            onChange: (value) => updateConfig('count', Number(value)) },
        ]} />
        <ReferenceMentionButton disabled={isBusy} onClick={() => promptRef.current?.openReferences()} />
        <ComposerActions disabled={!canGenerate} loading={isBusy} label="图片" points={getImagePointsCost(config.model, config.count)} />
      </div>
      {notice ? <p className="mt-3 px-1 text-[12px] leading-5 text-[#bcbcbc]" role="status">{notice}</p> : null}
      {!isLoadingProvider && !providerReady ? <p className="mt-2 px-1 text-[12px] leading-5 text-[#e4a4a4]" role="status">请先配置图像服务后再生成。</p> : null}
    </ComposerSurface>
  );
}

function VideoCreationComposer({ flow, node }: ComposerProps) {
  const { id } = node;
  const [provider, setProvider] = useState<PublicVideoProviderConfig | null>(null);
  const [isLoadingProvider, setIsLoadingProvider] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [notice, setNotice] = useState('');
  const promptRef = useRef<PromptReferenceEditorHandle>(null);
  const config: VideoNodeConfig = { ...defaultVideoNodeConfig, ...node.data.videoConfig };
  const prompt = node.data.body;
  const assets = node.data.referenceAssets ?? [];
  const model = provider?.model || config.model;
  const profile = getVideoModelProfile(model);
  const activeConfig: VideoNodeConfig = {
    ...config,
    provider: provider?.provider ?? config.provider,
    model,
    resolution: profile.resolutions.includes(config.resolution) ? config.resolution : profile.defaultResolution,
    aspectRatio: profile.aspectRatios.includes(config.aspectRatio) ? config.aspectRatio : profile.defaultAspectRatio,
    duration: Number.isInteger(config.duration) && config.duration >= profile.minDuration && config.duration <= profile.maxDuration
      ? config.duration : profile.defaultDuration,
  };
  const uploads = useReferenceUploads(flow, id, 'video', profile.maxReferences);
  const isGenerating = node.data.videoGenerationStatus === 'generating';
  const isBusy = isSubmitting || isGenerating;
  const candidates = useMemo(() => getVideoReferences(id, [node], []), [id, node]);
  const hasUnavailableUploads = assets.some((asset) => Boolean(asset.media.uploadStatus));
  const providerReady = Boolean(provider?.supported && provider.apiKeyConfigured && provider.modelConfigured && provider.baseUrlConfigured);
  const canGenerate = Boolean(prompt.trim()) && !hasUnavailableUploads && providerReady;

  useEffect(() => {
    let current = true;
    fetch('/api/video/config', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error('无法读取视频服务配置。');
        return response.json() as Promise<PublicVideoProviderConfig>;
      })
      .then((result) => { if (current) setProvider(result); })
      .catch((error: unknown) => { if (current) setNotice(error instanceof Error ? error.message : '无法读取视频服务配置。'); })
      .finally(() => { if (current) setIsLoadingProvider(false); });
    return () => { current = false; };
  }, []);

  const updateConfig = <Key extends keyof VideoNodeConfig>(key: Key, value: VideoNodeConfig[Key]) => {
    flow.updateNodeData(id, { videoConfig: { ...config, [key]: value } });
    setNotice('');
  };

  const handleGenerate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canGenerate || isBusy || flow.getNode(id)?.data.videoGenerationStatus === 'generating') return;
    if (isVideoGenerationEnabled()) {
      flow.updateNodeData(id, { creationRecordId: undefined, media: undefined, generationId: undefined, generatedAt: undefined, videoTaskId: undefined });
    }
    setIsSubmitting(true);
    setNotice('正在准备视频生成…');
    try {
      await runVideoNodeGeneration(id, flow, { config: activeConfig, waitForCompletion: false, beforeSubmit: async () => {
        const current = flow.getNode(id);
        if (!current) throw new Error('视频生成面板已关闭。');
        const creationRecordId = await createCreationGeneration({ ...current, data: { ...current.data, videoConfig: activeConfig } });
        flow.updateNodeData(id, { creationRecordId });
      } });
      setNotice(flow.getNode(id)?.data.videoGenerationStatus === 'succeeded' ? '视频已生成。' : '任务已提交，正在生成视频…');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '视频生成失败，请稍后重试。');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <ComposerSurface onSubmit={handleGenerate}>
      <div className="flex flex-col gap-2 @md:min-h-32 @md:flex-row @md:gap-4">
        <ComposerReferences kind="video" assets={assets} disabled={isBusy} error={uploads.error} onUpload={uploads.upload} onRemove={uploads.remove} />
        <div className="min-w-0 flex-1 px-3 [&_[contenteditable]]:text-sm">
          <PromptReferenceEditor ref={promptRef} integrated value={prompt} candidates={candidates}
            onChange={(value) => flow.updateNodeData(id, { body: value })} disabled={isBusy}
            ariaLabel="视频生成提示词" placeholder="描述视频画面与动作，或用 @ 引用上传的素材" emptyHint="请上传参考素材后再引用" />
        </div>
      </div>

      <div className="relative mt-3 flex flex-wrap items-center gap-2">
        <span className="inline-flex min-h-11 max-w-full items-center rounded-[10px] bg-white/[.045] px-3 text-[13px] text-[#e8e8e8]">
          <span className="sr-only">视频模型</span>
          <span className="truncate">{model || (isLoadingProvider ? '读取模型中…' : '未配置模型')}</span>
        </span>
        <ComposerSettings disabled={isBusy} summary={[activeConfig.aspectRatio, activeConfig.resolution, `${activeConfig.duration}s`]} groups={[
          { label: '画面比例', kind: 'ratio', value: activeConfig.aspectRatio,
            options: profile.aspectRatios.map((value) => ({ label: value, value })),
            onChange: (value) => updateConfig('aspectRatio', value as VideoNodeConfig['aspectRatio']) },
          { label: '分辨率', value: activeConfig.resolution,
            options: profile.resolutions.map((value) => ({ label: value, value })),
            onChange: (value) => updateConfig('resolution', value as VideoNodeConfig['resolution']) },
          { label: '选择视频生成时长', kind: 'slider', value: String(activeConfig.duration),
            min: profile.minDuration, max: profile.maxDuration, onChange: (value) => updateConfig('duration', Number(value)) },
        ]} />
        <ReferenceMentionButton disabled={isBusy} onClick={() => promptRef.current?.openReferences()} />
        <ComposerActions disabled={!canGenerate} loading={isBusy} label="视频" points={getVideoPointsCost(activeConfig.model)} />
      </div>
      {notice ? <p className="mt-3 px-1 text-[12px] leading-5 text-[#bcbcbc]" role="status">{notice}</p> : null}
      {!isLoadingProvider && !providerReady ? <p className="mt-2 px-1 text-[12px] leading-5 text-[#e4a4a4]" role="status">请先配置视频服务后再生成。</p> : null}
    </ComposerSurface>
  );
}

export function CreationComposer({ kind, ...props }: ComposerProps & { kind: CreationKind }) {
  return kind === 'image' ? <ImageCreationComposer {...props} /> : <VideoCreationComposer {...props} />;
}
