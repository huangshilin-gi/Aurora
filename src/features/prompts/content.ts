const allowedTags = new Set([
  'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'DIV', 'EM', 'H1', 'H2', 'H3', 'HR',
  'I', 'LI', 'OL', 'P', 'PRE', 'S', 'STRONG', 'TABLE', 'TBODY', 'TD', 'TH',
  'THEAD', 'TR', 'U', 'UL',
]);

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function serializeSafeNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent ?? '');
  if (!(node instanceof HTMLElement)) return '';
  if (['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'SVG', 'MATH'].includes(node.tagName)) return '';

  const children = Array.from(node.childNodes, serializeSafeNode).join('');
  if (!allowedTags.has(node.tagName)) return children;
  if (node.tagName === 'BR' || node.tagName === 'HR') return `<${node.tagName.toLowerCase()}>`;
  const tagName = node.tagName.toLowerCase();
  return `<${tagName}>${children}</${tagName}>`;
}

export function sanitizePromptHtml(value: string) {
  const document = new DOMParser().parseFromString(value, 'text/html');
  return Array.from(document.body.childNodes, serializeSafeNode).join('');
}

function textFromNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof HTMLElement)) return '';
  if (node.tagName === 'BR') return '\n';

  const text = Array.from(node.childNodes, textFromNode).join('');
  if (node.tagName === 'LI') return `- ${text}\n`;
  if (['P', 'DIV', 'BLOCKQUOTE', 'PRE', 'H1', 'H2', 'H3', 'HR', 'TR'].includes(node.tagName)) return `${text}\n`;
  return text;
}

export function promptHtmlToText(value: string) {
  const document = new DOMParser().parseFromString(sanitizePromptHtml(value), 'text/html');
  return document.body.textContent ? Array.from(document.body.childNodes, textFromNode).join('').replace(/\n{3,}/g, '\n\n').trim() : '';
}
