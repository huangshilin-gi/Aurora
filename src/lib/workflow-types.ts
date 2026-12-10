import type { Edge, Node } from '@xyflow/react';
import type { ImagePresetId } from '@/features/image-generation/presets';

export type WorkflowNodeKind = 'prompt' | 'material' | 'llm' | 'image' | 'draw' | 'panorama' | 'storyboard' | 'motion' | 'video' | 'agent';

export type ImageNodeConfig = {
  prompt: string;
  aspectRatio: string;
  size: string;
  model: string;
  count: number;
};

export type VideoAspectRatio = '1:1' | '3:4' | '16:9' | '4:3' | '9:16' | '21:9';
export type VideoResolution = '480p' | '720p' | '768p' | '1080p' | '4k';

export type VideoNodeConfig = {
  provider: string;
  model: string;
  resolution: VideoResolution;
  aspectRatio: VideoAspectRatio;
  duration: number;
};

export type ImageGenerationStatus = 'generating' | 'succeeded' | 'failed';
export type VideoGenerationStatus = 'generating' | 'succeeded' | 'failed' | 'cancelled';

export type WorkflowMediaAsset = {
  name: string;
  mimeType: string;
  url: string;
  storageUrl?: string;
  posterUrl?: string;
  uploadStatus?: 'uploading' | 'failed';
  uploadError?: string;
  durationSeconds?: number;
  kind: 'image' | 'video' | 'audio' | 'file';
};

export type StoryboardFrame = {
  id: string;
  referenceName: string;
  media: WorkflowMediaAsset;
  width: number;
  height: number;
  row: number;
  column: number;
};

export type NodeReferenceAsset = {
  id: string;
  referenceName: string;
  media: WorkflowMediaAsset;
  sourceNodeId?: string;
  sourceEdgeId?: string;
};

export type DrawingMark = {
  id: string;
  tool: 'brush' | 'rectangle' | 'circle' | 'arrow' | 'text';
  color: string;
  width: number;
  points: Array<{ x: number; y: number }>;
  text?: string;
  /** Font size relative to the shorter side of the original image. */
  fontSize?: number;
};

/** Crop bounds relative to the original image, preserving editable marks. */
export type DrawingCrop = { x: number; y: number; width: number; height: number };

export type WorkflowGroupBounds = { x: number; y: number; width: number; height: number };
export type WorkflowGroupData = { id: string; name: string; bounds: WorkflowGroupBounds };

export type WorkflowNodeData = {
  kind: WorkflowNodeKind;
  title: string;
  body: string;
  accent: string;
  group?: WorkflowGroupData;
  configOpen?: boolean;
  referenceName?: string;
  referenceAssets?: NodeReferenceAsset[];
  imageConfig?: ImageNodeConfig;
  imagePresetId?: ImagePresetId;
  videoConfig?: VideoNodeConfig;
  linkedPromptSnapshot?: string;
  imageGenerationStatus?: ImageGenerationStatus;
  imageError?: string;
  videoGenerationStatus?: VideoGenerationStatus;
  videoTaskId?: string;
  videoPointsSpent?: number;
  videoError?: string;
  videoGenerationStage?: string;
  motionCaptureConfig?: { contrast?: number; invert?: boolean; quality?: 'low' | 'medium' | 'high'; threshold?: number; background?: number };
  motionCaptureOutputMode?: 'depth';
  motionCaptureStatus?: 'processing' | 'succeeded' | 'failed';
  motionCaptureError?: string;
  motionCaptureProgress?: number;
  motionCaptureStage?: string;
  motionCaptureSourceNodeId?: string;
  motionCaptureSourceIsDirect?: boolean;
  motionCaptureInputMedia?: WorkflowMediaAsset;
  media?: WorkflowMediaAsset;
  /** Media attached directly to a text node for multimodal analysis. */
  attachments?: WorkflowMediaAsset[];
  analysis?: string;
  generatedImages?: WorkflowMediaAsset[];
  generationId?: string;
  creationRecordId?: string;
  generatedAt?: number;
  storyboardFrames?: StoryboardFrame[];
  storyboardSourceNodeId?: string;
  storyboardSourceIsDirect?: boolean;
  storyboardRows?: number;
  storyboardColumns?: number;
  storyboardStatus?: 'processing' | 'succeeded' | 'failed';
  storyboardError?: string;
  drawSourceNodeId?: string;
  drawMarks?: DrawingMark[];
  drawCrop?: DrawingCrop;
  panoramaUseBuiltInPrompt?: boolean;
  settings?: Record<string, string>;
};

export type WorkflowNode = Node<WorkflowNodeData>;
export type WorkflowImageSource = { kind: 'media' } | { kind: 'frame'; row: number; column: number } | { kind: 'generated'; index: number };
export type WorkflowEdgeImageReference = { referenceName: string; source: WorkflowImageSource };
export type WorkflowEdge = Edge<{ imageReferences?: WorkflowEdgeImageReference[] }>;
export type WorkflowSnapshot = { nodes: WorkflowNode[]; edges: WorkflowEdge[] };
export type AgentAttachment = Pick<WorkflowMediaAsset, 'name' | 'mimeType' | 'url' | 'posterUrl' | 'durationSeconds' | 'uploadStatus' | 'uploadError'> & {
  id: string;
  kind: 'image' | 'video' | 'audio';
};

export type AgentImagePlan = {
  title: string;
  summary: string;
  prompt: string;
  referenceNames: string[];
  aspectRatio: string;
  size: string;
  model: string;
  count: number;
};

export type AgentVideoPlan = {
  kind: 'video';
  title: string;
  summary: string;
  prompt: string;
  referenceNames: string[];
  aspectRatio: VideoAspectRatio;
  resolution: VideoResolution;
  duration: number;
  model: string;
  useDepth: boolean;
  sourceVideoName: string | null;
};

export type AgentMarketingVideoShot = {
  durationSeconds: number;
  visual: string;
  camera: string;
  productAction: string;
  dialogue: string;
  onScreenText: string;
  sound: string;
  sourceNames: string[];
};

export type AgentMarketingVideoProposalDraft = {
  title: string;
  objective: string;
  format: string;
  platform: string;
  market: string;
  audience: string;
  keySellingPoints: string[];
  callToAction: string;
  continuityNotes: string;
  summary: string;
  shots: AgentMarketingVideoShot[];
  videoPlan: AgentVideoPlan;
};

export type AgentMarketingVideoProposal = AgentMarketingVideoProposalDraft & {
  id: string;
  skillId: string;
  status: 'awaiting_confirmation' | 'confirmed' | 'replaced';
};

export type AgentStoryboardPlan = {
  kind: 'storyboard';
  title: string;
  summary: string;
  sourceImageName: string;
  rows: number;
  columns: number;
};

export type AgentMotionCapturePlan = {
  kind: 'motion-capture';
  title: string;
  summary: string;
  sourceVideoName: string;
  quality: 'low' | 'medium' | 'high';
  contrast: number;
  invert: boolean;
};

export type AgentPlan = AgentImagePlan | AgentVideoPlan | AgentStoryboardPlan | AgentMotionCapturePlan;

export type AgentImageSetProposalItem = {
  id: string;
  slot: string;
  direction: string;
  plan: AgentImagePlan;
};

export type AgentImageSetProductInfoRow = {
  label: string;
  values: string[];
  referenceNames?: string[];
};

export type AgentImageSetProductInfoLegacy = {
  product: string;
  category: string;
  sellingPoints: string[];
  audience: string;
  usageScenarios: string[];
};

export type WebSource = { title: string; url: string; referenceNames?: string[] };
export type ProductEvidence = WebSource & { excerpt: string };
export type AgentProductProfile = {
  skillId: string;
  referenceNames: string[];
  productInfo: AgentImageSetProductInfoRow[];
  globalStyle?: string;
  productSources?: WebSource[];
  productEvidence?: ProductEvidence[];
  productResearchStatus?: 'unavailable' | 'no-sources' | 'verification-unavailable';
};

export type AgentImageSetProposal = {
  id: string;
  skillId: string;
  title: string;
  summary: string;
  productInfo?: AgentImageSetProductInfoRow[] | AgentImageSetProductInfoLegacy;
  productSources?: WebSource[];
  productEvidence?: ProductEvidence[];
  productResearchStatus?: 'unavailable' | 'no-sources' | 'verification-unavailable';
  productReferenceKeys?: string[];
  globalStyle: string;
  status: 'awaiting_confirmation' | 'confirmed' | 'replaced';
  items: AgentImageSetProposalItem[];
};

export type AgentGeneratedOutput = {
  nodeId: string;
  title: string;
  media: WorkflowMediaAsset;
};

export type AgentGenerationResult = {
  outputs: AgentGeneratedOutput[];
  pointsSpent?: number;
};

export type AgentResultSummary = {
  text: string;
  table?: { headers: string[]; rows: string[][] };
};

type AgentWorkflowTaskBase = {
  id: string;
  version: number;
  materialNodeIds: string[];
  signature: string;
  status: 'ready' | 'cancelled' | 'superseded' | 'generating' | 'succeeded' | 'failed' | 'stale';
  error?: string;
  result?: AgentGenerationResult;
  revision?: boolean;
};

export type AgentWorkflowTask = AgentWorkflowTaskBase & ({
  kind?: 'image';
  plan: AgentImagePlan;
  imageNodeId: string;
} | {
  kind: 'video';
  plan: AgentVideoPlan;
  videoNodeId: string;
  motionNodeId?: string;
} | {
  kind: 'storyboard';
  plan: AgentStoryboardPlan;
  storyboardNodeId: string;
} | {
  kind: 'motion-capture';
  plan: AgentMotionCapturePlan;
  motionNodeId: string;
});

export type AgentSkillCallout = { id: string; name: string; supportingSkills?: Array<{ id: string; name: string }>; status: 'running' | 'complete' | 'failed' | 'cancelled'; stage?: 'research' | 'vision' | 'planning'; reused?: boolean };

export type AgentExecutionStep = {
  id: 'routing' | 'research' | 'vision' | 'planning' | 'revision' | 'proposal' | 'canvas' | 'depth' | 'generation' | 'summary';
  status: 'running' | 'complete' | 'failed' | 'cancelled';
};

export type AgentMessage = {
  id?: string;
  role: 'assistant' | 'user';
  text: string;
  attachments?: AgentAttachment[];
  workflow?: AgentWorkflowTask;
  workflows?: AgentWorkflowTask[];
  imageSetProposal?: AgentImageSetProposal;
  marketingVideoProposal?: AgentMarketingVideoProposal;
  productProfile?: AgentProductProfile & { productReferenceKeys: string[] };
  skillCallout?: AgentSkillCallout;
  executionSteps?: AgentExecutionStep[];
  resultSummary?: AgentResultSummary;
};

export type AgentSession = {
  id: string;
  title: string;
  messages: AgentMessage[];
  agentPrompt: string;
  agentAttachments?: AgentAttachment[];
  agentImageAliases?: Record<string, string>;
  agentGenerationSettings?: import('@/features/agent/generation-settings').AgentGenerationSettings;
};
