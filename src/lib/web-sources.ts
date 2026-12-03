import type { ProductEvidence, WebSource } from './workflow-types';

const maxProductEvidenceExcerptLength = 12_000;

export function parseWebSources(values: unknown): WebSource[] {
  if (!Array.isArray(values)) return [];
  const sources = new Map<string, WebSource>();
  for (const value of values as unknown[]) {
    if (!value || typeof value !== 'object' || !('url' in value) || typeof value.url !== 'string' || value.url.length > 2048) continue;
    const url = URL.parse(value.url);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue;
    const title = 'title' in value && typeof value.title === 'string' ? value.title.trim().slice(0, 200) : '';
    if (!sources.has(url.href)) sources.set(url.href, { title: title || url.hostname, url: url.href });
    if (sources.size === 12) break;
  }
  return [...sources.values()];
}

export function parseProductEvidence(values: unknown): ProductEvidence[] {
  if (!Array.isArray(values)) return [];
  const excerpts = new Map<string, ProductEvidence>();
  for (const value of values as unknown[]) {
    if (!value || typeof value !== 'object' || !('excerpt' in value) || typeof value.excerpt !== 'string') continue;
    const [source] = parseWebSources([value]);
    if (!source) continue;
    const excerpt = value.excerpt.trim();
    const existing = excerpts.get(source.url);
    const completeExcerpt = [existing?.excerpt, excerpt].filter(Boolean).filter((entry, index, all) => all.indexOf(entry) === index).join('\n');
    excerpts.set(source.url, { ...source, excerpt: completeExcerpt.slice(0, maxProductEvidenceExcerptLength) });
    if (excerpts.size === 12) break;
  }
  return [...excerpts.values()];
}
