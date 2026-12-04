import { referenceNamePattern } from '@/features/image-generation/references';
import type { WorkflowEdge, WorkflowNode } from '@/lib/workflow-types';

export function getNextTextNodeTitle(nodes: WorkflowNode[], reservedTitles: readonly string[] = []) {
  const titles = [...nodes.filter((node) => node.data.kind === 'prompt').map((node) => node.data.title), ...reservedTitles];
  const highestNumber = titles.reduce((highest, title) => {
    const match = title.trim().match(/^文本(?:\s*(\d+))?$/u);
    return match ? Math.max(highest, match[1] ? Number(match[1]) : 1) : highest;
  }, 0);
  return `文本${highestNumber + 1}`;
}

export function replaceReferenceName(text: string, previous: string, next: string): string {
  return text.replace(/@([\p{L}\p{N}_-]+)/gu, (mention, name: string) =>
    name.toLocaleLowerCase() === previous.toLocaleLowerCase() ? `@${next}` : mention);
}

/** Reference renames update downstream mentions; non-material node titles remain independent. */
export function renameWorkflowNode(nodes: WorkflowNode[], edges: WorkflowEdge[], id: string, value: string, field?: 'title' | 'referenceName'): WorkflowNode[] {
  const target = nodes.find((node) => node.id === id);
  if (!target) throw new Error('节点已被移除。');
  const material = target.data.kind === 'material';
  const reference = material || field === 'referenceName';
  const name = (reference ? value.trim().replace(/^@/, '') : value.trim()).trim();
  if (!name) throw new Error('名称不能为空。');
  if (reference && !referenceNamePattern.test(name)) throw new Error('名称限 1–32 个中英文、数字、下划线或连字符。');
  if (!reference && name.length > 100) throw new Error('节点名称不能超过 100 个字符。');
  if (reference ? name === target.data.referenceName : name === target.data.title) return nodes;
  if (reference) {
    const used = nodes.flatMap((node) => [node.id === id ? '' : node.data.referenceName ?? '',
      ...(node.data.referenceAssets ?? []).map((asset) => asset.referenceName),
      ...(node.data.storyboardFrames ?? []).map((frame) => frame.referenceName)]);
    if (used.some((entry) => entry.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new Error('引用名称已被使用，请换一个名称。');
    }
  }

  const downstream = new Set([id]);
  if (reference) {
    const pending = [id];
    while (pending.length) {
      const source = pending.pop();
      edges.filter((edge) => edge.source === source && !edge.data?.imageReferences).forEach((edge) => {
        if (!downstream.has(edge.target)) { downstream.add(edge.target); pending.push(edge.target); }
      });
    }
  }
  const previous = target.data.referenceName;
  return nodes.map((node) => {
    if (node.id === id) return { ...node, data: { ...node.data, ...(!reference || material ? { title: name } : {}), ...(reference ? { referenceName: name } : {}) } };
    if (!reference || !previous || !downstream.has(node.id)) return node;
    const body = replaceReferenceName(node.data.body, previous, name);
    const prompt = node.data.imageConfig && replaceReferenceName(node.data.imageConfig.prompt, previous, name);
    const linked = node.data.linkedPromptSnapshot && replaceReferenceName(node.data.linkedPromptSnapshot, previous, name);
    if (body === node.data.body && prompt === node.data.imageConfig?.prompt && linked === node.data.linkedPromptSnapshot) return node;
    return { ...node, data: { ...node.data, body,
      ...(node.data.imageConfig ? { imageConfig: { ...node.data.imageConfig, prompt: prompt! } } : {}),
      ...(linked !== undefined ? { linkedPromptSnapshot: linked } : {}),
    } };
  });
}
