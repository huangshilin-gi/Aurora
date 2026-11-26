import {
  BrainCircuit,
  FileImage,
  Grid2X2,
  ImagePlus,
  MessageSquare,
  Orbit,
  Pencil,
  ScanLine,
  Video,
  type LucideIcon
} from 'lucide-react'
import type {
  ImageNodeConfig,
  VideoNodeConfig,
  WorkflowNodeData,
  WorkflowNodeKind
} from '@/lib/workflow-types'

export type ToolItem = {
  kind: WorkflowNodeKind
  label: string
  icon: LucideIcon
  accent: string
}

export const nodePalette: ToolItem[] = [
  { kind: 'prompt', label: '提示词', icon: MessageSquare, accent: '#d4d7da' },
  { kind: 'material', label: '素材', icon: FileImage, accent: '#d4d7da' },
  // { kind: 'llm', label: '大模型', icon: BrainCircuit, accent: '#d4d7da' },
  { kind: 'image', label: '图像生成', icon: ImagePlus, accent: '#d4d7da' },
  { kind: 'video', label: '视频生成', icon: Video, accent: '#d4d7da' },
  // { kind: 'panorama', label: '全景生成', icon: Orbit, accent: '#d4d7da' },
  { kind: 'draw', label: '图层编辑', icon: Pencil, accent: '#d4d7da' },
  { kind: 'storyboard', label: '分镜', icon: Grid2X2, accent: '#d4d7da' },
  { kind: 'motion', label: '动作捕捉', icon: ScanLine, accent: '#d4d7da' }
]

export const defaultImageNodeConfig: ImageNodeConfig = {
  prompt: '',
  aspectRatio: '16:9',
  size: '2K',
  model: 'gpt-image-2',
  count: 1
}

export const defaultVideoNodeConfig: VideoNodeConfig = {
  provider: 'xcmapi',
  model: '',
  resolution: '768p',
  aspectRatio: '16:9',
  duration: 15
}

export function createNodeData(kind: WorkflowNodeKind): WorkflowNodeData {
  const item = nodePalette.find((entry) => entry.kind === kind)
  if (!item) throw new Error(`Unknown workflow node: ${kind}`)
  const defaultBody: Record<WorkflowNodeKind, string> = {
    prompt: '输入你的创作意图',
    material: '拖入图片、视频或音频素材',
    llm: '等待上游提示词',
    image: '等待输入提示词',
    panorama: '连接参考图生成 360° 全景',
    draw: '连接素材后绘制、添加文字或裁剪',
    storyboard: '连接一张分镜图后裁切',
    motion: '连接视频，分离人物与背景',
    video: '',
    agent: '等待上游节点'
  }
  return {
    kind,
    title: item.label,
    body: defaultBody[kind],
    accent: item.accent,
    ...(kind === 'image' ? { imageConfig: { ...defaultImageNodeConfig } } : {}),
    ...(kind === 'panorama'
      ? {
          imageConfig: { ...defaultImageNodeConfig, aspectRatio: '2:1' },
          panoramaUseBuiltInPrompt: true
        }
      : {}),
    ...(kind === 'video' ? { videoConfig: { ...defaultVideoNodeConfig } } : {})
  }
}
