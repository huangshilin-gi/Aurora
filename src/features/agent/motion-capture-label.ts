export function replaceMotionCaptureSourceAlias(text: string, alias: string, fileName: string): string {
  if (!alias || !fileName) return text;
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Auto aliases can touch Chinese text. Match a filename first so repeated parsing is safe.
  const token = new RegExp(`${escape(fileName)}|(?<![\\w-])@?${escape(alias)}(?![\\w-])`, 'giu');
  return text.replace(token, () => fileName);
}
