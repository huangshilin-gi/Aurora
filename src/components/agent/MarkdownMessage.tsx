'use client';

import { memo, useState, type ComponentProps, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import type { Plugin } from 'unified';
import { PromptReferenceText, type PromptReferenceCandidate } from '@/components/canvas/nodes/shared/PromptReferenceEditor';
import 'highlight.js/styles/github-dark.css';
import styles from './MarkdownMessage.module.css';

export function normalizeAIOutput(raw: string) {
  return raw
    .replace(/^```(?:markdown|md)?\s*\n/i, '')
    .replace(/\n```\s*$/, '')
    .trim();
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children);
  }
  return '';
}

function CodeBlock({ node: _node, children, ...props }: ComponentProps<'pre'> & { node?: unknown }) {
  const [copyLabel, setCopyLabel] = useState('复制');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(textOf(children));
      setCopyLabel('已复制');
      window.setTimeout(() => setCopyLabel('复制'), 1500);
    } catch {
      setCopyLabel('复制失败');
      window.setTimeout(() => setCopyLabel('复制'), 1500);
    }
  };

  return (
    <div className={styles.codeWrap}>
      <button type="button" onClick={() => { void copy(); }} className={styles.copyButton} aria-label={copyLabel}>
        {copyLabel}
      </button>
      <pre {...props} className={styles.pre}>{children}</pre>
    </div>
  );
}

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  title?: string | null;
  children?: MarkdownNode[];
};

function referencePlugin(candidates: PromptReferenceCandidate[]): Plugin {
  const knownReferences = new Set(candidates.filter(({ canReference }) => canReference)
    .map(({ referenceName }) => referenceName.toLocaleLowerCase()));
  const plugin: Plugin = () => (tree) => {
    const visit = (parent: MarkdownNode) => {
      if (!parent.children) return;
      const children: MarkdownNode[] = [];
      for (const child of parent.children) {
        if (child.type === 'text' && child.value) {
          const pattern = /@([\p{L}\p{N}_-]{1,32})/gu;
          let cursor = 0;
          let match = pattern.exec(child.value);
          let transformed = false;
          while (match) {
            if (knownReferences.has(match[1].toLocaleLowerCase())) {
              if (match.index > cursor) children.push({ type: 'text', value: child.value.slice(cursor, match.index) });
              children.push({
                type: 'link',
                url: `#aurora-reference/${encodeURIComponent(match[1])}`,
                title: null,
                children: [{ type: 'text', value: match[0] }],
              });
              cursor = match.index + match[0].length;
              transformed = true;
            }
            match = pattern.exec(child.value);
          }
          if (transformed) {
            if (cursor < child.value.length) children.push({ type: 'text', value: child.value.slice(cursor) });
          } else {
            children.push(child);
          }
          continue;
        }
        if (child.children && !['link', 'linkReference', 'image', 'imageReference', 'inlineCode', 'code', 'html'].includes(child.type)) {
          visit(child);
        }
        children.push(child);
      }
      parent.children = children;
    };
    visit(tree as unknown as MarkdownNode);
  };
  return plugin;
}

function MarkdownMessageView({ content, candidates = [] }: { content: string; candidates?: PromptReferenceCandidate[] }) {
  return (
    <div className={styles.markdownBody}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, referencePlugin(candidates)]}
        rehypePlugins={[rehypeHighlight]}
        components={{
          a: ({ node: _node, href, ...props }) => {
            const reference = href?.match(/^#aurora-reference\/(.+)$/u);
            if (reference) {
              let referenceName = reference[1];
              try {
                referenceName = decodeURIComponent(referenceName);
              } catch {
                return <span>{props.children}</span>;
              }
              return <PromptReferenceText value={`@${referenceName}`} candidates={candidates} largeText />;
            }
            const isExternal = /^https?:\/\//iu.test(href ?? '');
            return <a href={href} {...props} {...(isExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})} />;
          },
          table: ({ node: _node, children, ...props }) => (
            <div className={styles.tableScroll}>
              <table {...props}>{children}</table>
            </div>
          ),
          pre: (props) => <CodeBlock {...props} />,
        }}
      >
        {normalizeAIOutput(content)}
      </ReactMarkdown>
    </div>
  );
}

export const MarkdownMessage = memo(MarkdownMessageView);
