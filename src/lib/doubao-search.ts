import type { ProductEvidence } from './workflow-types';
import { parseWebSources } from './web-sources';

const endpoint = 'https://open.feedcoopapi.com/search_api/global_search';

export type DoubaoSearchResult = ProductEvidence;
export type DoubaoImageSearchCandidate = DoubaoSearchResult & { imageUrl?: string };

export function searchImageWithDoubao(imageUrl: string, apiKey: string, signal: AbortSignal): Promise<DoubaoImageSearchCandidate[]> {
  return searchDoubao({ SearchType: 'visual', ImageQuery: { Url: imageUrl }, DocCount: 8, MaxSnippetLength: 3000 }, apiKey, signal);
}

export async function searchWebWithDoubao(query: string, apiKey: string, signal: AbortSignal): Promise<DoubaoSearchResult[]> {
  const results = await searchDoubao({ Query: query, DocCount: 8, MaxSnippetLength: 3000 }, apiKey, AbortSignal.any([signal, AbortSignal.timeout(12_000)]));
  return results.filter(({ excerpt }) => excerpt).map(({ title, url, excerpt }) => ({ title, url, excerpt }));
}

async function searchDoubao(payload: Record<string, unknown>, apiKey: string, signal: AbortSignal): Promise<DoubaoImageSearchCandidate[]> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw new Error(`Doubao Search HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!isRecord(body) || !isRecord(body.Result) || (isRecord(body.ResponseMetadata) && body.ResponseMetadata.Error)
    || (body.Result.ErrorCode !== undefined && body.Result.ErrorCode !== 0)) {
    throw new Error('Doubao Search returned an invalid result');
  }
  if (!Array.isArray(body.Result.Documents)) return [];

  const results = new Map<string, DoubaoImageSearchCandidate>();
  for (const item of body.Result.Documents as unknown[]) {
    if (!isRecord(item)) continue;
    const [source] = parseWebSources([{ title: item.Title, url: item.Url }]);
    if (!source) continue;
    const snippets = Array.isArray(item.Snippet) ? item.Snippet.filter(isRecord) : [];
    const excerpt = snippets.flatMap(({ Type, Text }) => Type === 'text' && typeof Text === 'string' ? [Text.trim()] : []).join('\n');
    const [image] = parseWebSources(snippets.flatMap(({ Type, Image }) => Type === 'image' && isRecord(Image)
      ? [Image.ImageUrl, isRecord(Image.ThumbnailUrl) ? Image.ThumbnailUrl.Medium : undefined]
        .filter((url): url is string => typeof url === 'string' && url.startsWith('https://')).map((url) => ({ url })) : []));
    const existing = results.get(source.url);
    const fullExcerpt = [existing?.excerpt, excerpt].filter(Boolean).filter((value, index, all) => all.indexOf(value) === index).join('\n');
    results.set(source.url, { ...source, excerpt: fullExcerpt, imageUrl: existing?.imageUrl ?? image?.url });
    if (results.size === 8) break;
  }
  return [...results.values()];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
