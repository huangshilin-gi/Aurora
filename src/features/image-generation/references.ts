import type { WorkflowMediaAsset, WorkflowNode } from '@/lib/workflow-types';

export const referenceNamePattern = /^[\p{L}\p{N}_-]{1,32}$/u;

/** OpenAI 图像编辑只接受 PNG、JPEG、WebP；扩展名用于处理浏览器给不出 MIME 的文件。 */
export function getSupportedImageMimeType(mimeType: string, fileName: string): string | null {
  const normalizedMimeType = mimeType.toLowerCase();
  if (['image/png', 'image/jpeg', 'image/webp'].includes(normalizedMimeType)) return normalizedMimeType;

  const extension = fileName.split('.').pop()?.toLowerCase();
  if (extension === 'png') return 'image/png';
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'webp') return 'image/webp';
  return null;
}

/** 从上传文件名生成适合 @ 引用的默认名称，并避免同一画布上的别名冲突。 */
export function createUniqueReferenceName(fileName: string, existingNames: string[]): string {
  const stem = fileName.replace(/\.[^.]+$/, '');
  const base = stem
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'image';
  const usedNames = new Set(existingNames.map((name) => name.toLocaleLowerCase()));
  if (!usedNames.has(base.toLocaleLowerCase())) return base;

  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const suffixText = `-${suffix}`;
    const candidate = `${base.slice(0, 32 - suffixText.length)}${suffixText}`;
    if (!usedNames.has(candidate.toLocaleLowerCase())) return candidate;
  }

  return `${base.slice(0, 26)}-${Date.now().toString(36)}`;
}

/** 使用来源的自定义名称命名分镜，给从 1 开始的行列坐标预留长度。 */
export function createStoryboardFrameName(source: Pick<WorkflowNode['data'], 'kind' | 'title' | 'referenceName'>, row: number, column: number): string {
  const sourceName = source.kind === 'material' ? source.referenceName?.trim() || source.title : source.title;
  const suffix = `_${row}-${column}`;
  const base = sourceName.trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'image';
  return `${Array.from(base).slice(0, 32 - suffix.length).join('')}${suffix}`;
}

/** 提取提示词里唯一的 @ 别名，并按用户输入顺序返回。 */
export function extractMentionedReferenceNames(prompt: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const matcher = /@([\p{L}\p{N}_-]{1,32})/gu;
  for (const match of prompt.matchAll(matcher)) {
    const name = match[1];
    const key = name.toLocaleLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      names.push(name);
    }
  }
  return names;
}

/** 校验引用名唯一，避免一次 @ 引用意外对应到多个素材。 */
export function findDuplicateReferenceNames(nodes: WorkflowNode[], mediaKinds: WorkflowMediaAsset['kind'][] = ['image']): string[] {
  const counts = new Map<string, { label: string; count: number }>();
  for (const node of nodes) {
    if (node.data.kind !== 'material' || !node.data.media || !mediaKinds.includes(node.data.media.kind)) continue;
    const referenceName = node.data.referenceName?.trim();
    if (!referenceName) continue;
    const key = referenceName.toLocaleLowerCase();
    const current = counts.get(key);
    counts.set(key, { label: referenceName, count: (current?.count ?? 0) + 1 });
  }
  return [...counts.values()].filter((entry) => entry.count > 1).map((entry) => entry.label);
}

