import { useState } from 'react';
import { FileAudio, FileImage, FileVideo, X } from 'lucide-react';
import type { AgentAttachment } from '@/lib/workflow-types';
import { getTosImagePreviewUrl } from '@/lib/media-url';
import { agentMaterialLabels } from '@/features/agent/materials';

const materialIcons = { image: FileImage, video: FileVideo, audio: FileAudio };

function MaterialPreview({ asset }: { asset: AgentAttachment }) {
  const [failed, setFailed] = useState(false);
  const Icon = materialIcons[asset.kind];
  return asset.kind === 'image' && !failed
    ? <img src={getTosImagePreviewUrl(asset.url)} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
    : <span className="grid justify-items-center gap-1"><Icon size={20} aria-hidden="true" />{asset.kind !== 'image' ? <span className="text-[10px]">{agentMaterialLabels[asset.kind]}</span> : null}</span>;
}

export function AgentMaterialList({ attachments, onRemove, disabled = false }: {
  attachments: AgentAttachment[];
  onRemove?: (id: string) => void;
  disabled?: boolean;
}) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(56px,1fr))] gap-2" aria-label={onRemove ? '待发送素材' : '消息素材'}>
      {attachments.map((asset) => (
        <li key={asset.id} className="relative aspect-square min-w-0">
          <a href={asset.url} target="_blank" rel="noreferrer" className="grid size-full place-items-center overflow-hidden rounded-[10px] border border-white/[.12] bg-black/20 text-secondary transition-colors hover:border-white/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white" aria-label={`查看素材「${asset.name}」`} title={asset.name}>
            <MaterialPreview asset={asset} />
          </a>
          {onRemove ? <button type="button" className="absolute top-0 right-0 grid size-7 place-items-center rounded-lg text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white disabled:opacity-50 [@media(pointer:coarse)]:size-11" onClick={() => onRemove(asset.id)} disabled={disabled} aria-label={`移除素材「${asset.name}」`} title="移除素材"><span className="grid size-5 place-items-center rounded-full border border-white/20 bg-black/80 transition-colors hover:bg-black"><X size={12} aria-hidden="true" /></span></button> : null}
        </li>
      ))}
    </ul>
  );
}
