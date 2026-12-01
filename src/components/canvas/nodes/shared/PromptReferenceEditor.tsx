'use client';

import { useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CompositionEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import type { IconfontName } from '@/components/Iconfont';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';

export type PromptReferenceCandidate = {
  nodeId: string;
  referenceName: string;
  fileName: string;
  mediaKind: WorkflowMediaAsset['kind'];
  mimeType: string;
  url: string;
  storageUrl?: string;
  durationSeconds?: number;
  canReference: boolean;
};

type PromptReferenceEditorProps = {
  ref?: Ref<{ openReferences: () => void }>;
  value: string;
  candidates: PromptReferenceCandidate[];
  onChange: (value: string, fixedPrefixPresent: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
  placeholder: string;
  compact?: boolean;
  integrated?: boolean;
  menuPlacement?: 'top' | 'bottom';
  emptyHint?: string;
  expanded?: boolean;
  onSubmit?: () => void;
  footer?: ReactNode;
  fixedPrefix?: string;
  fixedPrefixIcon?: IconfontName;
};

type MentionRange = { node: Text; start: number; end: number; query: string };

const mediaKindLabels: Record<WorkflowMediaAsset['kind'], string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  file: '文件',
};

/** 把不可编辑的素材标签还原成提示词中的 @名称 文本。 */
function serializePromptNode(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return '';
  const element = node as HTMLElement;
  const referenceName = element.dataset?.promptReference;
  if (referenceName) return `@${referenceName}`;
  const fixedPrefix = element.dataset?.promptFixedPrefix;
  if (fixedPrefix) return fixedPrefix;
  if (element.tagName === 'BR') return '\n';

  const children = Array.from(node.childNodes);
  return children.reduce((text, child, index) => {
    const isBlock = child instanceof HTMLElement && ['DIV', 'P'].includes(child.tagName);
    const prefix = isBlock && index > 0 && text && !text.endsWith('\n') ? '\n' : '';
    return text + prefix + serializePromptNode(child);
  }, '');
}

/** 创建行内标签 DOM，避免把素材名或 URL 拼进 HTML 字符串。 */
function createReferenceChip(candidate: PromptReferenceCandidate): HTMLElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.promptReference = candidate.referenceName;
  chip.className = 'mx-0.5 inline-flex max-w-full translate-y-[2px] items-center gap-1.5 rounded-[7px] border border-white/[.2] bg-white/[.1] px-1.5 py-1 align-baseline text-[11px] leading-none text-[#ededed]';
  chip.setAttribute('aria-label', `引用${mediaKindLabels[candidate.mediaKind]}素材 ${candidate.referenceName}`);

  if (candidate.mediaKind === 'image') {
    const image = document.createElement('img');
    image.src = candidate.url;
    image.alt = '';
    image.className = 'h-4 w-4 shrink-0 rounded-[3px] object-cover';
    chip.append(image);
  } else {
    const mediaLabel = document.createElement('span');
    mediaLabel.className = 'shrink-0 rounded-[3px] bg-white/[.12] px-1 py-0.5 text-[8px]';
    mediaLabel.textContent = mediaKindLabels[candidate.mediaKind];
    chip.append(mediaLabel);
  }

  const name = document.createElement('span');
  name.className = 'max-w-[140px] truncate';
  name.textContent = candidate.referenceName;
  chip.append(name);
  return chip;
}

function createFixedPrefixChip(value: string, iconName?: IconfontName): HTMLElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.promptFixedPrefix = value;
  chip.className = 'mx-0.5 inline-flex shrink-0 items-center gap-1 rounded-[7px] border border-white/[.2] bg-white/[.1] px-2 py-1 align-baseline text-[11px] font-medium leading-none text-[#ededed]';
  chip.setAttribute('aria-label', value);
  if (iconName) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('iconfont', 'text-[13px]');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(svg.namespaceURI, 'use');
    use.setAttribute('href', `#${iconName}`);
    svg.append(use);
    chip.append(svg);
  }
  chip.append(document.createTextNode(value));
  return chip;
}

function hasFixedPrefixChip(editor: HTMLElement, fixedPrefix?: string): boolean {
  return Boolean(fixedPrefix && Array.from(editor.children).some((child) => (
    child instanceof HTMLElement && child.dataset.promptFixedPrefix === fixedPrefix
  )));
}

function renderPromptValue(editor: HTMLDivElement, value: string, candidates: PromptReferenceCandidate[], fixedPrefix?: string, fixedPrefixIcon?: IconfontName) {
  const fragment = document.createDocumentFragment();
  let editableValue = value;
  if (fixedPrefix) {
    fragment.append(createFixedPrefixChip(fixedPrefix, fixedPrefixIcon), document.createTextNode(' '));
    editableValue = value.startsWith(fixedPrefix) ? value.slice(fixedPrefix.length).trimStart() : value;
  }
  const candidateByName = new Map(candidates
    .filter((candidate) => candidate.canReference)
    .map((candidate) => [candidate.referenceName.toLocaleLowerCase(), candidate]));
  const parts = editableValue.split(/@([\p{L}\p{N}_-]{1,32})/gu);

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (index % 2 === 1) {
      const candidate = candidateByName.get(part.toLocaleLowerCase());
      fragment.append(candidate ? createReferenceChip(candidate) : document.createTextNode(`@${part}`));
    } else if (part) {
      const lines = part.split('\n');
      lines.forEach((line, lineIndex) => {
        if (lineIndex > 0) fragment.append(document.createElement('br'));
        if (line) fragment.append(document.createTextNode(line));
      });
    }
  }

  editor.replaceChildren(fragment);
}

/** Find an atomic tag beside the caret, ignoring empty text left by Range.insertNode. */
function adjacentDeletionTarget(editor: HTMLElement, range: Range, backwards: boolean): HTMLElement | null {
  let container = range.startContainer;
  let offset = range.startOffset;
  const direction = backwards ? -1 : 1;
  const isSpacer = (text: string) => /^[ \u00a0\u200b]*$/u.test(text);

  if (container.nodeType === Node.TEXT_NODE) {
    const text = container.textContent ?? '';
    if (!isSpacer(backwards ? text.slice(0, offset) : text.slice(offset))) return null;
    const parent = container.parentNode;
    if (!parent) return null;
    offset = Array.prototype.indexOf.call(parent.childNodes, container) + (backwards ? 0 : 1);
    container = parent;
  }

  while (editor.contains(container)) {
    const next = container.childNodes[offset + (backwards ? -1 : 0)];
    if (!next) {
      // Leave paragraph joins and line breaks between blocks to the browser.
      if (container === editor || (container instanceof HTMLElement && ['DIV', 'P'].includes(container.tagName))) return null;
      const parent = container.parentNode;
      if (!parent) return null;
      offset = Array.prototype.indexOf.call(parent.childNodes, container) + (backwards ? 0 : 1);
      container = parent;
      continue;
    }
    if (next instanceof HTMLElement) {
      if (next.dataset.promptReference || next.dataset.promptFixedPrefix) return next;
      if (next.tagName === 'BR') {
        let previous = next.previousSibling;
        while (previous?.nodeType === Node.TEXT_NODE && isSpacer(previous.textContent ?? '')) previous = previous.previousSibling;
        return backwards && previous instanceof HTMLElement && (previous.dataset.promptReference || previous.dataset.promptFixedPrefix) ? next : null;
      }
    }
    if (next.nodeType === Node.TEXT_NODE) {
      if (!isSpacer(next.textContent ?? '')) return null;
      offset += direction;
    } else if (next.hasChildNodes()) {
      container = next;
      offset = backwards ? next.childNodes.length : 0;
    } else {
      return null;
    }
  }
  return null;
}

function selectAdjacentPromptChipForDeletion(editor: HTMLElement, backwards: boolean): boolean {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return false;
  const range = selection.getRangeAt(0).cloneRange();
  if (!editor.contains(range.startContainer)) return false;
  const target = adjacentDeletionTarget(editor, range, backwards);
  if (!target) return false;
  if (backwards) range.setStartBefore(target);
  else range.setEndAfter(target);
  selection.removeAllRanges();
  selection.addRange(range);
  // The browser performs the deletion itself, keeping native undo/redo available.
  return true;
}

/** 以纯文本保存提示词，在编辑区内将已连接素材显示为原子标签。 */
export function PromptReferenceEditor({
  ref,
  value,
  candidates,
  onChange,
  disabled = false,
  ariaLabel,
  placeholder,
  compact = false,
  integrated = false,
  menuPlacement = 'top',
  emptyHint = '没有匹配的已连接素材',
  expanded = false,
  onSubmit,
  footer,
  fixedPrefix,
  fixedPrefixIcon,
}: PromptReferenceEditorProps) {
  const listId = useId();
  const editorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const mentionRangeRef = useRef<MentionRange | null>(null);
  const mentionQueryRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [activeOption, setActiveOption] = useState(0);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const menuOpen = !disabled && mentionQuery !== null;

  const matchingCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const query = mentionQuery.toLocaleLowerCase();
    return candidates.filter((candidate) => candidate.canReference
      && candidate.referenceName.toLocaleLowerCase().includes(query));
  }, [candidates, mentionQuery]);
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const menu = menuRef.current;
    const option = document.getElementById(`${listId}-${activeOption}`);
    if (!menu || !option) return;
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
    }
  }, [listId, menuOpen, mentionQuery, activeOption]);

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPosition(null);
      return;
    }
    const editor = editorRef.current;
    const menu = menuRef.current;
    if (!editor || !menu) return;
    let frame = 0;
    let lastLayout = '';
    const updatePosition = () => {
      const rect = editor.getBoundingClientRect();
      const width = Math.min(360, rect.width, window.innerWidth - 24);
      const above = rect.top - 20;
      const below = window.innerHeight - rect.bottom - 20;
      const placeAbove = menuPlacement === 'top' ? above >= 60 || above >= below : !(below >= 60 || below >= above);
      const maxHeight = Math.max(44, Math.min(224, placeAbove ? above : below));
      const height = Math.min(menu.scrollHeight, maxHeight);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const top = Math.max(12, Math.min(placeAbove ? rect.top - height - 8 : rect.bottom + 8, window.innerHeight - height - 12));
      const layout = `${left},${top},${width},${maxHeight}`;
      if (layout !== lastLayout) {
        lastLayout = layout;
        setMenuPosition({ left, top, width, maxHeight });
      }
      // Canvas panning and node animations move the anchor without a resize or scroll event.
      frame = requestAnimationFrame(updatePosition);
    };
    updatePosition();
    return () => cancelAnimationFrame(frame);
  }, [menuOpen, menuPlacement]);

  // 父级每次输入都会更新 value；仅在值确实从外部改变时重建 DOM，避免中文输入和光标跳动。
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const prefixChip = editor.querySelector('[data-prompt-fixed-prefix]');
    const iconHref = prefixChip?.querySelector('use')?.getAttribute('href') ?? undefined;
    const expectedIconHref = fixedPrefixIcon ? `#${fixedPrefixIcon}` : undefined;
    const prefixMatches = fixedPrefix
      ? prefixChip?.getAttribute('data-prompt-fixed-prefix') === fixedPrefix && iconHref === expectedIconHref
      : !prefixChip;
    if (serializePromptNode(editor) === value && prefixMatches) return;
    renderPromptValue(editor, value, candidates, fixedPrefix, fixedPrefixIcon);
  }, [value, candidates, fixedPrefix, fixedPrefixIcon]);

  const refreshMention = useCallback(() => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    const node = selection?.focusNode;
    if (!editor || !selection || !node || !editor.contains(node) || node.nodeType !== Node.TEXT_NODE) {
      mentionRangeRef.current = null;
      mentionQueryRef.current = null;
      setMentionQuery(null);
      return;
    }

    const textNode = node as Text;
    const caretOffset = selection.focusOffset;
    const prefix = textNode.data.slice(0, caretOffset);
    const match = prefix.match(/@([\p{L}\p{N}_-]{0,32})$/u);
    if (!match) {
      mentionRangeRef.current = null;
      mentionQueryRef.current = null;
      setMentionQuery(null);
      return;
    }

    const start = caretOffset - match[0].length;
    mentionRangeRef.current = { node: textNode, start, end: caretOffset, query: match[1] };
    if (mentionQueryRef.current !== match[1]) setActiveOption(0);
    mentionQueryRef.current = match[1];
    setMentionQuery(match[1]);
  }, []);

  const syncValue = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    onChange(serializePromptNode(editor), hasFixedPrefixChip(editor, fixedPrefix));
    refreshMention();
  }, [onChange, refreshMention]);

  useImperativeHandle(ref, () => ({
    openReferences: () => {
      const editor = editorRef.current;
      if (!editor || disabled) return;
      editor.focus();
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      if (selection.rangeCount && editor.contains(selection.anchorNode)) {
        range.setStart(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset);
        range.setEnd(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset);
      } else {
        range.selectNodeContents(editor);
        range.collapse(false);
      }
      range.deleteContents();
      const mention = document.createTextNode('@');
      range.insertNode(mention);
      range.setStart(mention, 1);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      syncValue();
    },
  }), [disabled, syncValue]);

  const insertReference = useCallback((candidate: PromptReferenceCandidate) => {
    const editor = editorRef.current;
    const mentionRange = mentionRangeRef.current;
    if (disabled || !editor || !mentionRange || !editor.contains(mentionRange.node)) return;

    const range = document.createRange();
    range.setStart(mentionRange.node, mentionRange.start);
    range.setEnd(mentionRange.node, mentionRange.end);
    range.deleteContents();

    const chip = createReferenceChip(candidate);
    const spacer = document.createTextNode(' ');
    range.insertNode(spacer);
    range.insertNode(chip);
    range.setStart(spacer, spacer.length);
    range.collapse(true);

    editor.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    mentionRangeRef.current = null;
    mentionQueryRef.current = null;
    setMentionQuery(null);
    onChange(serializePromptNode(editor), hasFixedPrefixChip(editor, fixedPrefix));
  }, [disabled, onChange]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    // IME 用 Enter 确认中文候选字时，不应被素材菜单拦截。
    if (event.nativeEvent.isComposing || isComposingRef.current) return;
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey && !event.altKey
      && editorRef.current && selectAdjacentPromptChipForDeletion(editorRef.current, event.key === 'Backspace')) {
      event.stopPropagation();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && onSubmit) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (mentionQuery !== null && matchingCandidates.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        setActiveOption((current) => (current + direction + matchingCandidates.length) % matchingCandidates.length);
      } else if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        insertReference(matchingCandidates[Math.min(activeOption, matchingCandidates.length - 1)]);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        mentionQueryRef.current = null;
        setMentionQuery(null);
        mentionRangeRef.current = null;
      }
    }
  };

  const handleCompositionStart = (_event: CompositionEvent<HTMLDivElement>) => {
    isComposingRef.current = true;
  };

  const handleCompositionEnd = () => {
    isComposingRef.current = false;
    syncValue();
  };

  return (
    <div className={`relative ${expanded ? 'flex min-h-0 flex-1 flex-col' : ''} ${footer ? 'rounded-[14px] bg-black/30 transition-colors focus-within:bg-black/45' : ''}`}>
      <div
        ref={editorRef}
        className={`nodrag nowheel w-full overflow-y-auto whitespace-pre-wrap break-words leading-[1.75] text-[#e5e5e5] outline-none empty:before:content-[attr(data-placeholder)] empty:before:text-muted ${integrated ? `${expanded ? 'min-h-[min(320px,45dvh)] max-h-none flex-1' : 'min-h-[112px] max-h-52'} bg-transparent px-0 py-2 text-[13px]` : `px-3 py-2.5 text-[12px] ${footer ? 'min-h-28 max-h-48 rounded-t-[13px]' : `rounded-[11px] border border-white/[.13] bg-black/30 transition focus:border-white/45 focus:ring-2 focus:ring-white/[.08] ${compact ? 'min-h-20 max-h-36' : 'min-h-[112px]'}`}`}`}
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-label={ariaLabel}
        aria-multiline="true"
        aria-controls={mentionQuery !== null && matchingCandidates.length ? listId : undefined}
        aria-activedescendant={mentionQuery !== null && matchingCandidates.length ? `${listId}-${activeOption}` : undefined}
        data-placeholder={placeholder}
        onInput={() => { if (!disabled && !isComposingRef.current) syncValue(); }}
        onKeyDown={handleKeyDown}
        onKeyUp={refreshMention}
        onMouseUp={refreshMention}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        onBlur={() => { mentionQueryRef.current = null; setMentionQuery(null); mentionRangeRef.current = null; }}
      />
      {footer}

      {menuOpen ? createPortal(
        <div ref={menuRef} id={listId} data-prompt-reference-menu
          className="nodrag nopan nowheel fixed z-[110] overflow-y-auto overscroll-contain rounded-[12px] border border-white/[.16] bg-[#191919] p-1.5 text-[#ededed] shadow-[0_16px_40px_rgba(0,0,0,.55)] [scrollbar-color:var(--color-muted)_transparent] [scrollbar-width:thin]"
          style={menuPosition ?? { visibility: 'hidden', left: 0, top: 0, width: 360 }}
          role={matchingCandidates.length ? 'listbox' : 'status'} aria-label="选择引用素材"
          onMouseDown={(event) => event.preventDefault()}>
          {matchingCandidates.length ? matchingCandidates.map((candidate, index) => (
            <button
              key={candidate.nodeId}
              id={`${listId}-${index}`}
              type="button"
              className={`flex min-h-11 w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left transition ${index === activeOption ? 'bg-white/[.12]' : 'hover:bg-white/[.08]'}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === activeOption}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertReference(candidate)}
            >
              {candidate.mediaKind === 'image' ? (
                <img className="h-8 w-8 shrink-0 rounded-[6px] border border-white/[.12] object-cover" src={candidate.url} alt="" />
              ) : (
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] border border-white/[.12] bg-white/[.06] text-[8px] text-muted">{mediaKindLabels[candidate.mediaKind]}</span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11px] font-medium text-white">{candidate.referenceName}</span>
                <span className="mt-0.5 block truncate text-[10px] text-muted">{candidate.fileName}</span>
              </span>
              <span className="text-[10px] text-muted">↵</span>
            </button>
          )) : <div className="px-1.5 py-1 text-[10px] leading-5 text-muted">{candidates.some((candidate) => candidate.referenceName && candidate.referenceName.toLocaleLowerCase().includes(mentionQuery.toLocaleLowerCase()))
            ? '该素材暂不可引用或名称重复'
            : emptyHint}</div>}
        </div>, document.body,
      ) : null}
    </div>
  );
}
