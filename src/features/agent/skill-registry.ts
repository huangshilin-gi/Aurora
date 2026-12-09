import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load as loadYaml } from 'js-yaml';
import { maxImageSetPlanItems, type AgentPlanningContext } from './plans';
import { imagePlanAspectRatios, imagePlanSizes } from './generation-settings';
import type { ImageAspectRatio, ImageResolution } from '@/features/image-generation/types';
import { agentToolPrompts } from './prompt';

export type AgentSkillTool = 'visual-analysis' | 'web-search' | 'motion-capture';

const skillToolIds = new Map<string, AgentSkillTool>([
  ['视觉素材分析', 'visual-analysis'],
  ['Web 搜索', 'web-search'],
  ['深度捕捉', 'motion-capture'],
]);
export type AgentSkillExecutor = 'conversation' | 'image-workflow' | 'image-set-workflow' | 'video-workflow' | 'marketing-video-workflow';
export type AgentSkillToolDeclaration = {
  id: AgentSkillTool;
  name: string;
  invocationTiming: string;
  description: string;
};
export type AgentImageOutputProfile = {
  taskType: string;
  keywords: string[];
  aspectRatio: ImageAspectRatio | 'preserve-source';
  size: ImageResolution;
  fallback: boolean;
};

export const agentToolDeclarations: Record<AgentSkillTool, AgentSkillToolDeclaration> = {
  'visual-analysis': {
    id: 'visual-analysis',
    name: '视觉素材分析',
    invocationTiming: agentToolPrompts.visualAnalysis.invocationTiming,
    description: agentToolPrompts.visualAnalysis.description,
  },
  'web-search': {
    id: 'web-search',
    name: 'Web 搜索',
    invocationTiming: agentToolPrompts.webSearch.invocationTiming,
    description: agentToolPrompts.webSearch.description,
  },
  'motion-capture': {
    id: 'motion-capture',
    name: '深度捕捉',
    invocationTiming: agentToolPrompts.motionCapture.invocationTiming,
    description: agentToolPrompts.motionCapture.description,
  },
};

export type AgentSkill = {
  id: string;
  name: string;
  description: string;
  executor: AgentSkillExecutor;
  requires: string[];
  tools: AgentSkillToolDeclaration[];
  body: string;
  supportsImageRevision?: boolean;
  maxImageSetItems?: number;
  reusableProductFields?: string[];
  webSearchInstructions?: string;
  webSearchFallback?: 'visual-analysis';
  imageOutputProfiles?: AgentImageOutputProfile[];
};

const skillDirectory = join(process.cwd(), 'src', 'features', 'agent', 'skills');
const workflowTypes: Record<string, AgentSkillExecutor> = {
  '普通对话': 'conversation',
  '单张图片': 'image-workflow',
  '图片组方案': 'image-set-workflow',
  '视频工作流': 'video-workflow',
  '营销视频工作流': 'marketing-video-workflow',
};

export async function loadAgentSkills(): Promise<AgentSkill[]> {
  const files = (await readdir(skillDirectory)).filter((file) => file.endsWith('.md')).sort();
  const loaded = await Promise.allSettled(files.map(async (file) => {
    const source = await readFile(join(skillDirectory, file), 'utf8');
    const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/);
    if (!match) throw new Error(`技能文件「${file}」缺少有效的 YAML frontmatter。`);

    const metadata: unknown = loadYaml(match[1]);
    if (!isRecord(metadata) || Object.keys(metadata).sort().join(',') !== 'description,name'
      || typeof metadata.name !== 'string' || !isValidSkillName(metadata.name)
      || typeof metadata.description !== 'string' || !metadata.description.trim() || [...metadata.description].length > 500) {
      throw new Error(`技能文件「${file}」的 frontmatter 必须只包含有效的 name 和 description。`);
    }

    const id = file.slice(0, -3);
    const body = match[2].trim();
    if (!body.startsWith(`# ${metadata.name}\n`)) throw new Error(`技能文件「${file}」正文必须以「# ${metadata.name}」作为一级标题。`);
    const runtime = parseRuntimeCapabilities(body, file);
    return {
      id,
      name: metadata.name.trim(),
      description: metadata.description.trim(),
      executor: runtime.executor,
      requires: runtime.requires,
      tools: runtime.tools,
      body,
      supportsImageRevision: runtime.supportsImageRevision,
      maxImageSetItems: runtime.maxImageSetItems,
      reusableProductFields: runtime.reusableProductFields,
      webSearchInstructions: runtime.webSearchInstructions,
      webSearchFallback: runtime.webSearchFallback,
      imageOutputProfiles: runtime.imageOutputProfiles,
    } satisfies AgentSkill;
  }));

  const skills: AgentSkill[] = [];
  const names = new Set<string>();
  for (const [index, result] of loaded.entries()) {
    if (result.status === 'rejected') {
      console.warn('[agent] 技能文件加载失败', files[index]);
      continue;
    }
    const skill = result.value;
    if (names.has(skill.name)) {
      console.warn('[agent] 技能名称重复', files[index], skill.name);
      continue;
    }
    names.add(skill.name);
    skills.push(skill);
  }
  return skills;
}

export function getAgentToolDeclaration(skill: AgentSkill | undefined, toolId: AgentSkillTool) {
  return skill?.tools.find(({ id }) => id === toolId) ?? agentToolDeclarations[toolId];
}

export function selectAgentToolReferenceAssets(tools: AgentSkillTool[], context: AgentPlanningContext, requiredNames: string[]) {
  if (!tools.length) return [];

  const assets = context.visualAssets ?? [];
  const names = new Set(requiredNames.map((name) => name.toLowerCase()));
  return assets.filter(({ referenceName, selected }) => names.size ? names.has(referenceName.toLowerCase()) : selected).slice(0, 4);
}

export function selectAgentToolReferenceImages(tools: AgentSkillTool[], context: AgentPlanningContext, requiredNames: string[]) {
  return selectAgentToolReferenceAssets(tools, context, requiredNames).filter(({ kind }) => kind !== 'video');
}

function parseRuntimeCapabilities(body: string, file: string) {
  const runtimeSection = getSection(body, '运行时能力');
  const workflowMatch = runtimeSection?.match(/^\s*-\s*工作流类型：([^\r\n]+)\s*$/m);
  const requiredInputMatch = runtimeSection?.match(/^\s*-\s*必需输入：([^\r\n]+)\s*$/m);
  const workflowType = workflowMatch?.[1].trim() ?? '普通对话';
  const executor = workflowTypes[workflowType];
  if (!executor) throw new Error(`技能文件「${file}」声明了不支持的工作流类型「${workflowType}」。`);
  const maxItemsMatch = runtimeSection?.match(/^\s*-\s*最多图位：([^\r\n]+)$/m);
  const maxImageSetItems = maxItemsMatch ? Number(maxItemsMatch[1].trim()) : undefined;
  const reusableProductFields = runtimeSection?.match(/^\s*-\s*复用商品字段：([^\r\n]+)$/m)?.[1].split('、').map((field) => field.trim()).filter(Boolean);
  if (maxImageSetItems !== undefined && (executor !== 'image-set-workflow' || !Number.isInteger(maxImageSetItems)
    || maxImageSetItems < 1 || maxImageSetItems > maxImageSetPlanItems)) {
    throw new Error(`技能文件「${file}」的最多图位设置无效。`);
  }

  const toolSection = getSection(body, '工具使用规范');
  const tools = toolSection?.split(/\r?\n/).map(parseTableRow)
    .filter((cells): cells is string[] => Boolean(cells))
    .flatMap(([name, invocationTiming = '', description = '']) => {
      const id = skillToolIds.get(name);
      return id ? [{ id, name, invocationTiming, description }] : [];
    }) ?? [];
  const requires = requiredInputMatch?.[1].includes('商品参考图') ? ['product-image'] : [];
  const imageOutputProfiles = parseImageOutputProfiles(body, file);
  return {
    executor,
    requires,
    tools,
    supportsImageRevision: /^\s*-\s*单图续改：支持\s*$/m.test(runtimeSection ?? ''),
    maxImageSetItems,
    reusableProductFields,
    webSearchInstructions: getSection(body, '参考素材检索')?.trim() || undefined,
    webSearchFallback: /^\s*-\s*Web 搜索资料不足时：视觉素材分析\s*$/m.test(runtimeSection ?? '') ? 'visual-analysis' as const : undefined,
    imageOutputProfiles,
  };
}

function parseImageOutputProfiles(body: string, file: string): AgentImageOutputProfile[] | undefined {
  const section = getSection(body, '图片规格策略');
  if (!section) return undefined;
  const rows = section.split(/\r?\n/).map(parseTableRow).filter((row): row is string[] => Boolean(row));
  const profiles: AgentImageOutputProfile[] = [];
  for (const row of rows) {
    if (row[0] === '任务类型') continue;
    const [taskType, keywordText, aspectRatio, size] = row;
    if (row.length !== 4 || !taskType || !keywordText || !size
      || !(imagePlanAspectRatios.includes(aspectRatio as ImageAspectRatio) || aspectRatio === 'preserve-source')
      || !imagePlanSizes.includes(size as ImageResolution)) {
      throw new Error(`技能文件「${file}」的图片规格策略包含无效设置。`);
    }
    const fallback = keywordText === '*';
    const keywords = fallback ? [] : keywordText.split(/[、，,]/u).map((keyword) => keyword.trim()).filter(Boolean);
    if (!fallback && !keywords.length) throw new Error(`技能文件「${file}」的图片规格策略缺少识别词。`);
    profiles.push({ taskType: taskType.trim(), keywords, aspectRatio: aspectRatio as AgentImageOutputProfile['aspectRatio'],
      size: size as ImageResolution, fallback });
  }
  if (!profiles.length || profiles.filter(({ fallback }) => fallback).length !== 1) {
    throw new Error(`技能文件「${file}」的图片规格策略必须包含且仅包含一条默认规则。`);
  }
  return profiles;
}

function getSection(body: string, heading: string) {
  const lines = body.split(/\r?\n/);
  const headingIndex = lines.indexOf(`## ${heading}`);
  if (headingIndex === -1) return undefined;
  const sectionLines = [];
  for (const line of lines.slice(headingIndex + 1)) {
    if (line.startsWith('## ')) break;
    sectionLines.push(line);
  }
  return sectionLines.join('\n');
}

function parseTableRow(line: string) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|') || /^\|\s*:?-{2,}/u.test(trimmed)) return null;
  return trimmed.slice(1, -1).split('|').map((cell) => cell.trim());
}

function isValidSkillName(name: string) {
  return [...name].length <= 30 && /^[\p{Script=Han}A-Za-z0-9]+(?:-[\p{Script=Han}A-Za-z0-9]+)*$/u.test(name);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
