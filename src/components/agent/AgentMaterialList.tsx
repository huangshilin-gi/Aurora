import { FileAudio, FileImage, FileVideo, Type } from 'lucide-react';
import type { AgentAttachment } from '@/lib/workflow-types';
import type { PromptTextNodeReference } from '@/components/canvas/nodes/shared/PromptReferenceEditor';

const materialIcons = { image: FileImage, video: FileVideo, audio: FileAudio };

export function AgentTextReferences({ textReferences }: { textReferences: PromptTextNodeReference[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(56px,1fr))] gap-2" aria-label="引用文本">
      {textReferences.map(({ nodeId, title }) => (
        <li key={`text-${nodeId}`} className="relative aspect-square min-w-0">
          <div role="img" className="grid size-full place-items-center overflow-hidden rounded-[10px] border border-white/[.12] bg-black/20 text-secondary"
            aria-label={`引用文本「${title}」`} title={title}>
            <Type size={22} aria-hidden="true" />
            <span className="sr-only">{title}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function AgentMaterialTags({ attachments }: { attachments: AgentAttachment[] }) {
  return (
    <ul className="flex max-w-full flex-wrap gap-1.5" aria-label="消息素材标签">
      {attachments.map((asset) => {
        const Icon = materialIcons[asset.kind];
        return (
          <li key={asset.id} className="min-w-0 max-w-full">
            <span className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-md bg-black/20 px-2 text-[14px] text-secondary" title={asset.name}>
              <Icon size={13} className="shrink-0" aria-hidden="true" />
              <span className="truncate">{asset.name}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
