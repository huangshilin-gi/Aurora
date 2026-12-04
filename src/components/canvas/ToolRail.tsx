'use client';

import { useRef, useState } from 'react';
import { Plus, Type } from 'lucide-react';
import { nodePalette, type ToolItem } from './node-palette';
import { WorkflowNodeIcon } from './WorkflowNodeIcon';
import type { WorkflowNodeKind } from '@/lib/workflow-types';

const materialTool = nodePalette.find((tool) => tool.kind === 'material')!;
const nodeTools = nodePalette.filter((tool) => tool.kind !== 'material');

export function ToolRail({ onAddNode, onUploadMaterial, hideOnNarrow = false, assetManagerOpen = false }: {
  onAddNode: (kind: WorkflowNodeKind) => void;
  onUploadMaterial: () => void;
  hideOnNarrow?: boolean;
  assetManagerOpen?: boolean;
}) {
  const railRef = useRef<HTMLElement>(null);
  const [hint, setHint] = useState<{ kind: WorkflowNodeKind; label: string; top: number } | null>(null);

  const showName = (button: HTMLButtonElement, tool: ToolItem) => {
    if (!railRef.current) return;
    const buttonBounds = button.getBoundingClientRect();
    const railBounds = railRef.current.getBoundingClientRect();
    setHint({ kind: tool.kind, label: tool.label, top: buttonBounds.top - railBounds.top + buttonBounds.height / 2 });
  };

  return (
    <aside ref={railRef} data-canvas-overlay="left" className={`absolute ${assetManagerOpen ? 'left-[calc(var(--canvas-assets-width)_+_18px)] max-[760px]:left-[calc(var(--canvas-assets-width)_+_8px)]' : 'left-[18px] max-[760px]:left-2'} top-[calc(50%+24px)] z-10 flex max-h-[calc(100dvh-180px)] w-[60px] -translate-y-1/2 flex-col items-center rounded-[18px] border border-white/[.14] bg-panel/85 p-[7px] backdrop-blur-2xl max-[760px]:max-h-[calc(100dvh-160px)] max-[760px]:w-[56px] max-[760px]:rounded-[16px] max-[760px]:p-[5px] ${hideOnNarrow ? 'max-[760px]:hidden' : ''}`} aria-label="画布工具" onPointerLeave={() => setHint(null)} onKeyDown={(event) => { if (event.key === 'Escape') setHint(null); }}>
      <button type="button" className="mb-1 grid size-11 shrink-0 cursor-pointer place-items-center rounded-full bg-[#f4f4f6] text-[#171717] transition-colors hover:bg-white active:bg-[#dedee3] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        aria-label="上传素材" onClick={onUploadMaterial}
        onPointerEnter={(event) => { if (event.pointerType !== 'touch') showName(event.currentTarget, materialTool); }}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showName(event.currentTarget, materialTool); }}
        onBlur={() => setHint(null)}>
        <Plus size={22} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <div className="grid min-h-0 w-full gap-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" onScroll={() => setHint(null)}>
        {nodeTools.map((tool) => (
          <button key={tool.kind} type="button" className="grid h-11 w-full shrink-0 place-items-center rounded-[12px] text-[#d4d7da] transition-colors hover:bg-white/[.1] hover:text-white focus-visible:bg-white/[.1] focus-visible:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white" onClick={() => onAddNode(tool.kind)}
            onPointerEnter={(event) => { if (event.pointerType !== 'touch') showName(event.currentTarget, tool); }}
            onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) showName(event.currentTarget, tool); }}
            onBlur={() => setHint(null)} aria-label={`添加${tool.label}`}>
            {tool.kind === 'prompt' ? <Type size={20} aria-hidden="true" /> : <WorkflowNodeIcon kind={tool.kind} size={20} />}
          </button>
        ))}
      </div>
      {hint ? (
        <div key={hint.kind} aria-hidden="true" className="absolute left-full z-20 -translate-y-1/2 pl-3" style={{ top: hint.top }}>
          <span className="block whitespace-nowrap rounded-lg border border-line-strong bg-panel px-3 py-2 text-xs font-medium leading-5 text-ink">{hint.label}</span>
        </div>
      ) : null}
    </aside>
  );
}
