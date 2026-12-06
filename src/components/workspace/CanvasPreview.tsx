'use client';

import { useEffect, useState } from 'react';
import { Iconfont } from '@/components/Iconfont';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { CanvasMediaSession } from '@/features/workspaces/canvas-repository';
import type { CanvasPreviewMedia, CanvasSummary } from '@/features/workspaces/types';
import { getImagePreviewUrl, getWorkflowMediaUrl } from '@/lib/media-url';

type ResolvedPreview = { key: string; media: WorkflowMediaAsset | null };

function playVideoPreview(event: React.PointerEvent<HTMLVideoElement>) {
  if (event.pointerType !== 'mouse') return;
  void event.currentTarget.play().catch(() => {});
}

function resetVideoPreview(event: React.PointerEvent<HTMLVideoElement>) {
  const video = event.currentTarget;
  video.pause();
  if (video.readyState > 0) video.currentTime = 0;
}

export function CanvasPreview({ preview, previewMedia }: {
  preview: CanvasSummary['preview'];
  previewMedia?: CanvasPreviewMedia;
}) {
  const mediaKind = previewMedia?.kind;
  const mediaName = previewMedia?.name;
  const mediaMimeType = previewMedia?.mimeType;
  const mediaUrl = previewMedia?.url;
  const mediaStorageUrl = previewMedia?.storageUrl;
  const mediaDuration = previewMedia?.durationSeconds;
  const mediaKey = mediaKind && mediaUrl ? `${mediaKind}:${mediaStorageUrl || mediaUrl}` : '';
  const [resolvedPreview, setResolvedPreview] = useState<ResolvedPreview | null>(null);

  useEffect(() => {
    if (!mediaKind || !mediaUrl || !mediaKey) {
      setResolvedPreview(null);
      return;
    }

    let active = true;
    const mediaSession = new CanvasMediaSession();
    const media: WorkflowMediaAsset = {
      kind: mediaKind,
      name: mediaName ?? '',
      mimeType: mediaMimeType ?? '',
      url: mediaUrl,
      storageUrl: mediaStorageUrl,
      durationSeconds: mediaDuration,
    };

    void mediaSession.restoreMedia(media).then((restored) => {
      if (active) setResolvedPreview({ key: mediaKey, media: restored });
    }).catch(() => {
      if (active) setResolvedPreview({ key: mediaKey, media: null });
    });

    return () => {
      active = false;
      mediaSession.dispose();
    };
  }, [mediaDuration, mediaKey, mediaKind, mediaMimeType, mediaName, mediaStorageUrl, mediaUrl]);

  const media = resolvedPreview?.key === mediaKey ? resolvedPreview.media : undefined;
  if (mediaKey && media === undefined) return <div className="h-full w-full bg-[#16161a]" aria-hidden="true" />;
  if (media?.kind === 'image') return (
    <img src={getImagePreviewUrl(media)} alt="" className="block h-full w-full object-cover" loading="lazy" decoding="async" draggable={false} />
  );
  if (media?.kind === 'video') return (
    <video
      key={media.storageUrl || media.url}
      src={getWorkflowMediaUrl(media)}
      className="block h-full w-full object-cover"
      muted
      playsInline
      preload="metadata"
      controls={false}
      aria-hidden="true"
      onPointerEnter={playVideoPreview}
      onPointerLeave={resetVideoPreview}
    />
  );

  if (!preview.nodes.length) return (
    <div className="flex h-full items-center justify-center gap-2 text-sm text-muted">
      <Iconfont name="icon-huabu" size={18} />空白画布
    </div>
  );

  const left = Math.min(...preview.nodes.map((node) => node.x));
  const top = Math.min(...preview.nodes.map((node) => node.y));
  const width = Math.max(...preview.nodes.map((node) => node.x + node.width)) - left;
  const height = Math.max(...preview.nodes.map((node) => node.y + node.height)) - top;
  const padding = Math.max(width, height) * 0.12 + 30;
  const byId = new Map(preview.nodes.map((node) => [node.id, node]));

  return (
    <svg viewBox={`${left - padding} ${top - padding} ${width + padding * 2} ${height + padding * 2}`} className="h-full w-full p-4" aria-hidden="true">
      {preview.edges.map((edge, index) => {
        const source = byId.get(edge.source);
        const target = byId.get(edge.target);
        if (!source || !target) return null;
        const startX = source.x + source.width;
        const startY = source.y + source.height / 2;
        const endY = target.y + target.height / 2;
        const bend = Math.max(60, Math.abs(target.x - startX) / 2);
        return <path key={index} d={`M ${startX} ${startY} C ${startX + bend} ${startY}, ${target.x - bend} ${endY}, ${target.x} ${endY}`} fill="none" stroke="var(--color-secondary)" strokeWidth="2" />;
      })}
      {preview.nodes.map((node) => (
        <g key={node.id}>
          <rect x={node.x} y={node.y} width={node.width} height={node.height} rx="12" fill="var(--color-panel)" stroke="var(--color-line-strong)" strokeWidth="2" />
          <text x={node.x + 18} y={node.y + 30} fill="var(--color-ink)" fontSize="16">{node.title.slice(0, 14)}</text>
          <rect x={node.x + 18} y={node.y + 52} width={Math.max(20, node.width - 36)} height={Math.max(12, node.height - 70)} rx="6" fill="var(--color-surface)" />
          <circle cx={node.x + node.width} cy={node.y + node.height / 2} r="5" fill="var(--color-secondary)" />
          <circle cx={node.x} cy={node.y + node.height / 2} r="5" fill="var(--color-secondary)" />
        </g>
      ))}
    </svg>
  );
}
