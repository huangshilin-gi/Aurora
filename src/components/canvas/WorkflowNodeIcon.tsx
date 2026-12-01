import { Bot, BrainCircuit, FileImage, MessageSquare, Orbit, ScanLine } from 'lucide-react';
import { Iconfont } from '@/components/Iconfont';
import type { WorkflowNodeKind } from '@/lib/workflow-types';

const nodeIcons = {
  prompt: MessageSquare,
  material: FileImage,
  llm: BrainCircuit,
  image: 'icon-tuxiangshengcheng',
  video: 'icon-shipinshengcheng',
  panorama: Orbit,
  draw: 'icon-bianji',
  storyboard: 'icon-chaifenfenjing',
  motion: ScanLine,
  agent: Bot,
} as const;

export function WorkflowNodeIcon({ kind, size, className, strokeWidth }: {
  kind: WorkflowNodeKind;
  size: number;
  className?: string;
  strokeWidth?: number;
}) {
  const icon = nodeIcons[kind];
  if (typeof icon === 'string') return <Iconfont name={icon} size={size} className={className} />;

  const Icon = icon;
  return <Icon size={size} className={className} strokeWidth={strokeWidth} aria-hidden="true" />;
}
