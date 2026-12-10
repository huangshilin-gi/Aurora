'use client';

import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CompositionEvent, type DragEvent, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { AudioLines, ChevronDown, ChevronRight, File as FileIcon, Image as ImageIcon, LoaderCircle, Type, Video } from 'lucide-react';
import type { IconfontName } from '@/components/Iconfont';
import type { StoryboardReferenceGridPreview } from '@/features/image-generation/references';
import { getImagePreviewUrl } from '@/lib/media-url';
import type { WorkflowMediaAsset } from '@/lib/workflow-types';
import { promptHtmlToText } from '@/features/prompts/content';

export type PromptReferenceCandidate = {
  nodeId: string;
  referenceName: string;
  fileName: string;
  displayName?: string;
  mediaKind: WorkflowMediaAsset['kind'];
  mimeType: string;
  url: string;
  storageUrl?: string;
  posterUrl?: string;
  durationSeconds?: number;
  uploadStatus?: WorkflowMediaAsset['uploadStatus'];
  uploadError?: string;
  canReference: boolean;
  menuGroup?: 'direct' | 'category' | 'hidden';
  storyboardGridPreview?: StoryboardReferenceGridPreview;
};

export type PromptTextNodeReference = {
  nodeId: string;
  title: string;
  content: string;
};

type PromptReferenceEditorProps = {
  ref?: Ref<PromptReferenceEditorHandle>;
  value: string;
  candidates: PromptReferenceCandidate[];
  textNodes?: PromptTextNodeReference[];
  onTextNodeReference?: (node: PromptTextNodeReference) => void;
  onChange: (value: string, fixedPrefixPresent: boolean) => void;
  disabled?: boolean;
  ariaLabel: string;
  placeholder: string;
  compact?: boolean;
  integrated?: boolean;
  menuPlacement?: 'top' | 'bottom';
  emptyHint?: string;
  expanded?: boolean;
  largeText?: boolean;
  movableReferences?: boolean;
  enableSavedPrompts?: boolean;
  onSubmit?: () => void;
  footer?: ReactNode;
  fixedPrefix?: string;
  fixedPrefixIcon?: IconfontName;
};

export type PromptReferenceEditorHandle = {
  openReferences: () => void;
  insertReferences: (candidates: PromptReferenceCandidate[], atCursor: boolean, moveReferences?: ReadonlySet<string>) => boolean;
  insertTextReference: (reference: PromptTextNodeReference) => boolean;
  insertPromptContent: (content: string) => boolean;
  removeReferences: (referenceNames: string[]) => boolean;
};

type MentionRange = { node: Text; start: number; end: number; query: string };
type SlashRange = { node: Text; start: number; end: number; query: string };
type PromptSuggestion = { id: string; name: string; description: string };
type ReferenceCategoryId = 'image' | 'video' | 'audio' | 'text';

const referenceCategories: Array<{ id: ReferenceCategoryId; label: string; icon: typeof ImageIcon }> = [
  { id: 'image', label: '图片', icon: ImageIcon },
  { id: 'video', label: '视频', icon: Video },
  { id: 'audio', label: '音频', icon: AudioLines },
  { id: 'text', label: '文本', icon: Type },
];

const mediaKindLabels: Record<WorkflowMediaAsset['kind'], string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  file: '文件',
};

const mediaKindIcons = { image: ImageIcon, video: Video, audio: AudioLines, file: FileIcon };
const chipThumbnailClassName = 'size-4 shrink-0 rounded-[3px]';

export function ReferenceVideoThumbnail({ posterUrl, className }: { posterUrl?: string; className: string }) {
  return <span aria-hidden="true" className={`relative grid shrink-0 place-items-center overflow-hidden bg-white/[.08] text-[#b8b8b8] ${className}`}>
    {posterUrl ? <img src={getImagePreviewUrl(posterUrl)} alt="" loading="lazy" decoding="async" draggable={false}
      className="pointer-events-none absolute inset-0 size-full object-cover" /> : <Video className="size-[60%]" />}
  </span>;
}

function ReferenceMediaMenuItem({ candidate, id, group, active, onHighlight, onChoose }: {
  candidate: PromptReferenceCandidate;
  id: string;
  group: 'direct' | 'category';
  active: boolean;
  onHighlight: () => void;
  onChoose: () => void;
}) {
  const Icon = mediaKindIcons[candidate.mediaKind];
  const label = candidate.displayName ?? (group === 'direct' ? candidate.fileName : candidate.referenceName);
  return (
    <button id={id} type="button" role={group === 'direct' ? 'menuitem' : 'option'} tabIndex={-1}
      aria-selected={group === 'category' ? active : undefined} title={candidate.displayName ?? candidate.fileName}
      className={'flex min-h-[52px] w-full items-center gap-3 rounded-[12px] px-3 text-left text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-white '
        + (active ? 'bg-white/[.1]' : 'hover:bg-white/[.08]')}
      onMouseEnter={onHighlight} onClick={onChoose}>
      {candidate.mediaKind === 'image' && candidate.url ? (
        <img className="size-8 shrink-0 rounded-[9px] object-cover" src={getImagePreviewUrl(candidate)} alt="" />
      ) : candidate.mediaKind === 'video' ? (
        <ReferenceVideoThumbnail posterUrl={candidate.posterUrl} className="size-8 rounded-[9px]" />
      ) : (
        <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-white/[.08] text-[#b8b8b8]">
          <Icon size={18} aria-hidden="true" />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
    </button>
  );
}

const referenceChipClassName = 'mx-0.5 inline-flex max-w-full items-center gap-1.5 rounded-[7px] border border-white/[.2] bg-white/[.1] px-1.5 py-1 align-middle text-[11px] leading-none text-[#ededed]';
const largeReferenceChipClassName = referenceChipClassName.replace('text-[11px]', 'text-[14px]');
const referenceDragPreviewGap = 28;

/** 把不可编辑的素材标签还原成提示词中的 @名称 文本。 */
function serializePromptNode(node: Node, separateReferences = false): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return '';
  const element = node as HTMLElement;
  const referenceName = element.dataset?.promptReference;
  if (referenceName) return `@${referenceName}`;
  const fixedPrefix = element.dataset?.promptFixedPrefix;
  if (fixedPrefix) return fixedPrefix;
  if (element.tagName === 'BR') return '\n';

  let previousWasReference = false;
  return Array.from(node.childNodes).reduce((text, child, index) => {
    const isBlock = child instanceof HTMLElement && ['DIV', 'P'].includes(child.tagName);
    const content = serializePromptNode(child, separateReferences);
    if (!content && !isBlock) return text;
    const isReference = child instanceof HTMLElement && Boolean(child.dataset.promptReference);
    const prefix = isBlock && index > 0 && text && !text.endsWith('\n') ? '\n'
      : separateReferences && previousWasReference && (isReference || /^[\p{L}\p{N}_-]/u.test(content)) ? ' ' : '';
    previousWasReference = isReference;
    return text + prefix + content;
  }, '');
}

function updateReferenceChipLabel(chip: HTMLElement, name: HTMLElement, candidate: PromptReferenceCandidate) {
  const label = candidate.displayName ?? candidate.referenceName;
  if (name.textContent !== label) {
    name.textContent = label;
    chip.setAttribute('aria-label', `引用${mediaKindLabels[candidate.mediaKind]}素材 ${label}`);
  }
  const title = candidate.displayName ?? candidate.fileName;
  if (chip.title !== title) chip.title = title;
}

function updateReferenceChipUploadState(chip: HTMLElement, candidate: PromptReferenceCandidate) {
  const thumbnail = chip.querySelector<HTMLElement>('[data-prompt-reference-thumbnail]');
  const image = thumbnail?.querySelector<HTMLImageElement>('img');
  if (candidate.mediaKind === 'image' && image) {
    const preview = getImagePreviewUrl(candidate);
    if (image.src !== preview) image.src = preview;
  }
  if (candidate.mediaKind === 'video' && thumbnail) {
    let preview = thumbnail.querySelector<HTMLVideoElement>('video');
    if (candidate.uploadStatus && candidate.url.startsWith('blob:')) {
      if (!preview) {
        preview = document.createElement('video');
        preview.muted = true;
        preview.autoplay = true;
        preview.loop = true;
        preview.playsInline = true;
        preview.preload = 'metadata';
        preview.className = 'size-full object-cover';
        thumbnail.replaceChildren(preview);
      }
      if (preview.src !== candidate.url) preview.src = candidate.url;
    } else if (preview) {
      preview.remove();
      thumbnail.textContent = candidate.posterUrl ? '' : '视频';
      if (candidate.posterUrl) {
        const poster = document.createElement('img');
        poster.src = getImagePreviewUrl(candidate.posterUrl);
        poster.alt = '';
        poster.draggable = false;
        poster.className = 'size-full object-cover';
        thumbnail.append(poster);
      }
    }
  }
  const existingOverlay = chip.querySelector<HTMLElement>('[data-prompt-reference-upload-overlay]');
  if (!candidate.uploadStatus) {
    existingOverlay?.remove();
    chip.classList.remove('relative', 'overflow-hidden');
    return;
  }
  chip.classList.add('relative', 'overflow-hidden');
  const overlay = existingOverlay ?? document.createElement('span');
  overlay.dataset.promptReferenceUploadOverlay = '';
  overlay.className = 'pointer-events-none absolute inset-0 grid place-items-center rounded-[inherit] bg-black/65';
  overlay.setAttribute('aria-label', candidate.uploadStatus === 'uploading' ? '素材上传中' : candidate.uploadError || '素材上传失败');
  overlay.replaceChildren();
  const indicator = document.createElement('span');
  indicator.className = candidate.uploadStatus === 'uploading'
    ? 'size-2.5 animate-spin rounded-full border-2 border-white/45 border-t-white'
    : 'grid size-3 place-items-center rounded-full bg-red-200 text-[9px] font-semibold text-red-950';
  if (candidate.uploadStatus === 'failed') indicator.textContent = '!';
  overlay.append(indicator);
  if (!existingOverlay) chip.append(overlay);
}

/** 创建行内标签 DOM，避免把素材名或 URL 拼进 HTML 字符串。 */
function createReferenceChip(candidate: PromptReferenceCandidate, largeText = false, movable = false): HTMLElement {
  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dataset.promptReference = candidate.referenceName;
  chip.className = largeText ? largeReferenceChipClassName : referenceChipClassName;
  if (movable) {
    chip.draggable = true;
    chip.classList.add('cursor-grab', 'active:cursor-grabbing');
  }
  if (candidate.mediaKind === 'image') {
    const thumbnail = document.createElement('span');
    thumbnail.dataset.promptReferenceThumbnail = '';
    thumbnail.className = `${chipThumbnailClassName} relative overflow-hidden`;
    const image = document.createElement('img');
    image.src = getImagePreviewUrl(candidate);
    image.alt = '';
    image.draggable = false;
    image.className = 'size-full object-cover';
    thumbnail.append(image);
    chip.append(thumbnail);
  } else if (candidate.mediaKind === 'video' && candidate.url) {
    const thumbnail = document.createElement('span');
    thumbnail.dataset.promptReferenceThumbnail = '';
    thumbnail.className = `${chipThumbnailClassName} relative grid place-items-center overflow-hidden bg-white/[.12] text-[8px]`;
    thumbnail.setAttribute('aria-hidden', 'true');
    if (candidate.uploadStatus && candidate.url.startsWith('blob:')) {
      const video = document.createElement('video');
      video.src = candidate.url;
      video.muted = true;
      video.autoplay = true;
      video.loop = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.className = 'size-full object-cover';
      thumbnail.append(video);
    } else if (candidate.posterUrl) {
      const image = document.createElement('img');
      image.src = getImagePreviewUrl(candidate.posterUrl);
      image.alt = '';
      image.draggable = false;
      image.className = 'size-full object-cover';
      thumbnail.append(image);
    } else {
      thumbnail.textContent = '视频';
    }
    chip.append(thumbnail);
  } else {
    const mediaLabel = document.createElement('span');
    mediaLabel.className = 'shrink-0 rounded-[3px] bg-white/[.12] px-1 py-0.5 text-[8px]';
    mediaLabel.textContent = mediaKindLabels[candidate.mediaKind];
    chip.append(mediaLabel);
  }

  const name = document.createElement('span');
  name.dataset.promptReferenceLabel = '';
  name.className = 'max-w-[140px] truncate';
  updateReferenceChipLabel(chip, name, candidate);
  chip.append(name);
  updateReferenceChipUploadState(chip, candidate);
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

function renderPromptValue(editor: HTMLDivElement, value: string, candidatesByName: ReadonlyMap<string, PromptReferenceCandidate>, fixedPrefix?: string, fixedPrefixIcon?: IconfontName, largeText = false, movable = false) {
  const fragment = document.createDocumentFragment();
  let editableValue = value;
  if (fixedPrefix) {
    fragment.append(createFixedPrefixChip(fixedPrefix, fixedPrefixIcon), document.createTextNode(' '));
    editableValue = value.startsWith(fixedPrefix) ? value.slice(fixedPrefix.length).trimStart() : value;
  }
  const parts = editableValue.split(/@([\p{L}\p{N}_-]{1,32})/gu);

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (index % 2 === 1) {
      const candidate = candidatesByName.get(part.toLocaleLowerCase());
      fragment.append(candidate ? createReferenceChip(candidate, largeText, movable) : document.createTextNode(`@${part}`));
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

function getReferenceDropRange(editor: HTMLElement, event: DragEvent<HTMLDivElement>): Range | null {
  const { clientX, clientY, target } = event;
  const chip = target instanceof Element ? target.closest<HTMLElement>('[data-prompt-reference]') : null;
  if (chip && editor.contains(chip)) {
    const rect = chip.getBoundingClientRect();
    const range = document.createRange();
    if (clientX < rect.left + rect.width / 2) range.setStartBefore(chip);
    else range.setStartAfter(chip);
    range.collapse(true);
    return range;
  }
  const point = document.caretPositionFromPoint?.(clientX, clientY);
  const range = point ? document.createRange() : document.caretRangeFromPoint?.(clientX, clientY);
  if (point) range?.setStart(point.offsetNode, point.offset);
  if (!range || !editor.contains(range.startContainer)) return null;
  range.collapse(true);
  return range;
}

export function PromptReferenceText({ value, candidates, largeText = false }: {
  value: string;
  candidates: PromptReferenceCandidate[];
  largeText?: boolean;
}) {
  const candidateByName = new Map(candidates
    .filter((candidate) => candidate.canReference)
    .map((candidate) => [candidate.referenceName.toLocaleLowerCase(), candidate]));
  const parts = value.split(/@([\p{L}\p{N}_-]{1,32})/gu);

  return (
    <>
      {parts.map((part, index) => {
        if (index % 2 === 0) return part;
        const candidate = candidateByName.get(part.toLocaleLowerCase());
        if (!candidate) return `@${part}`;
        const label = candidate.displayName ?? candidate.referenceName;
        return (
          <span key={index} className={largeText ? largeReferenceChipClassName : referenceChipClassName}
            aria-label={`引用${mediaKindLabels[candidate.mediaKind]}素材 ${label}`} title={candidate.displayName ?? candidate.fileName}>
            {candidate.mediaKind === 'image' ? <img src={getImagePreviewUrl(candidate)} alt="" className={`${chipThumbnailClassName} object-cover`} />
              : candidate.mediaKind === 'video' ? <ReferenceVideoThumbnail posterUrl={candidate.posterUrl} className={chipThumbnailClassName} />
              : <span className="shrink-0 rounded-[3px] bg-white/[.12] px-1 py-0.5 text-[8px]">{mediaKindLabels[candidate.mediaKind]}</span>}
            <span className="max-w-[140px] truncate">{label}</span>
          </span>
        );
      })}
    </>
  );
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
          return backwards && previous instanceof HTMLElement && (previous.dataset.promptReference || previous.dataset.promptFixedPrefix) ? previous : null;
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

function adjacentPromptChipForDeletion(editor: HTMLElement, backwards: boolean): HTMLElement | null {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!editor.contains(range.startContainer)) return null;
  const target = adjacentDeletionTarget(editor, range, backwards);
  return target?.dataset.promptReference || target?.dataset.promptFixedPrefix ? target : null;
}

/** 以纯文本保存提示词，在编辑区内将已连接素材显示为原子标签。 */
export function PromptReferenceEditor({
  ref,
  value,
  candidates,
  textNodes,
  onTextNodeReference,
  onChange,
  disabled = false,
  ariaLabel,
  placeholder,
  compact = false,
  integrated = false,
  menuPlacement = 'top',
  emptyHint = '没有匹配的已连接素材',
  expanded = false,
  largeText = false,
  movableReferences = false,
  enableSavedPrompts = false,
  onSubmit,
  footer,
  fixedPrefix,
  fixedPrefixIcon,
}: PromptReferenceEditorProps) {
  const listId = useId();
  const editorRef = useRef<HTMLDivElement>(null);
  const lastCaretRange = useRef<Range | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const mentionRangeRef = useRef<MentionRange | null>(null);
  const mentionQueryRef = useRef<string | null>(null);
  const slashRangeRef = useRef<SlashRange | null>(null);
  const slashQueryRef = useRef<string | null>(null);
  const promptRequestRef = useRef(0);
  const isComposingRef = useRef(false);
  const [isComposing, setIsComposing] = useState(false);
  const draggedReference = useRef<HTMLElement | null>(null);
  const dropCaret = useRef<HTMLDivElement>(null);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [promptSuggestions, setPromptSuggestions] = useState<PromptSuggestion[]>([]);
  const [promptPage, setPromptPage] = useState(0);
  const [promptHasMore, setPromptHasMore] = useState(false);
  const [promptLoading, setPromptLoading] = useState(false);
  const [promptLoaded, setPromptLoaded] = useState(false);
  const [promptLoadError, setPromptLoadError] = useState('');
  const [activeOption, setActiveOption] = useState(0);
  const [activeCategory, setActiveCategory] = useState<ReferenceCategoryId | null>(null);
  const [activeRootIndex, setActiveRootIndex] = useState(0);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const [submenuPosition, setSubmenuPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const isCategoryMenu = textNodes !== undefined;
  const promptMenuOpen = !disabled && enableSavedPrompts && slashQuery !== null;
  const menuOpen = !disabled && (mentionQuery !== null || promptMenuOpen);
  const categoryMenuOpen = isCategoryMenu && !promptMenuOpen;
  const editableValue = fixedPrefix && value.startsWith(fixedPrefix) ? value.slice(fixedPrefix.length) : value;
  const showPlaceholder = editableValue.trim().length === 0 && !isComposing;

  const candidatesByName = useMemo(() => new Map(candidates
    .filter((candidate) => candidate.canReference || candidate.uploadStatus)
    .map((candidate) => [candidate.referenceName.toLocaleLowerCase(), candidate])), [candidates]);
  const matchingCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    const query = mentionQuery.toLocaleLowerCase();
    return candidates.filter((candidate) => candidate.canReference && candidate.menuGroup !== 'hidden'
      && (candidate.referenceName.toLocaleLowerCase().includes(query)
        || candidate.displayName?.toLocaleLowerCase().includes(query)
        || (candidate.menuGroup === 'direct' && candidate.fileName.toLocaleLowerCase().includes(query))));
  }, [candidates, mentionQuery]);
  const matchingTextNodes = useMemo(() => {
    if (mentionQuery === null) return [];
    const query = mentionQuery.toLocaleLowerCase();
    return (textNodes ?? []).filter((node) => node.title.toLocaleLowerCase().includes(query));
  }, [mentionQuery, textNodes]);
  const { directCandidates, categoryCandidates } = useMemo(() => {
    const directCandidates: PromptReferenceCandidate[] = [];
    const categoryCandidates = { image: [] as PromptReferenceCandidate[], video: [] as PromptReferenceCandidate[], audio: [] as PromptReferenceCandidate[] };
    for (const candidate of matchingCandidates) {
      if (candidate.menuGroup === 'direct') directCandidates.push(candidate);
      else if (candidate.mediaKind !== 'file') categoryCandidates[candidate.mediaKind].push(candidate);
    }
    return { directCandidates, categoryCandidates };
  }, [matchingCandidates]);
  const hasCanvasAudio = candidates.some(({ mediaKind, menuGroup, canReference }) => mediaKind === 'audio'
    && menuGroup !== 'direct' && menuGroup !== 'hidden' && canReference);
  const availableCategories = hasCanvasAudio ? referenceCategories : referenceCategories.filter(({ id }) => id !== 'audio');
  const rootOptionCount = directCandidates.length + availableCategories.length;
  const rootIndex = Math.min(activeRootIndex, rootOptionCount - 1);
  const matchingPromptSuggestions = promptSuggestions.filter((prompt) => prompt.name.toLocaleLowerCase()
    .includes((slashQuery ?? '').trim().toLocaleLowerCase()));
  const activeCategoryOptionCount = activeCategory === 'text'
    ? matchingTextNodes.length
    : activeCategory ? categoryCandidates[activeCategory].length : 0;
  const optionCount = promptMenuOpen ? matchingPromptSuggestions.length : isCategoryMenu ? activeCategoryOptionCount : matchingCandidates.length;
  const optionIndex = Math.min(activeOption, Math.max(0, optionCount - 1));
  const activeMediaCandidates = activeCategory && activeCategory !== 'text' ? categoryCandidates[activeCategory] : [];
  const activeCategoryLabel = referenceCategories.find((category) => category.id === activeCategory)?.label;
  const activeOptionId = promptMenuOpen
    ? matchingPromptSuggestions.length ? listId + '-prompt-' + optionIndex : undefined
    : isCategoryMenu
    ? activeCategory ? activeCategoryOptionCount ? listId + '-option-' + optionIndex : undefined : listId + '-root-' + rootIndex
    : matchingCandidates.length ? listId + '-' + optionIndex : undefined;
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const menu = categoryMenuOpen && activeCategory ? submenuRef.current : menuRef.current;
    const option = activeOptionId ? document.getElementById(activeOptionId) : null;
    if (!menu || !option) return;
    if (option.offsetTop < menu.scrollTop) menu.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = option.offsetTop + option.offsetHeight - menu.clientHeight;
    }
  }, [activeCategory, activeOptionId, categoryMenuOpen, menuOpen, mentionQuery, promptMenuOpen, slashQuery]);

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPosition(null);
      setSubmenuPosition(null);
      return;
    }
    const editor = editorRef.current;
    const menu = menuRef.current;
    if (!editor || !menu) return;
    let frame = 0;
    let lastLayout = '';
    const updatePosition = () => {
      const rect = editor.getBoundingClientRect();
      const availableWidth = window.innerWidth - 24;
      const categoryWidth = Math.min(248, Math.max(140, Math.floor((availableWidth - 8) / 2)), availableWidth);
      const width = categoryMenuOpen ? categoryWidth : Math.min(360, rect.width, availableWidth);
      const above = rect.top - 20;
      const below = window.innerHeight - rect.bottom - 20;
      const placeAbove = menuPlacement === 'top' ? above >= 60 || above >= below : !(below >= 60 || below >= above);
      const maxHeight = Math.max(44, Math.min(categoryMenuOpen ? 420 : promptMenuOpen ? 300 : 224, placeAbove ? above : below));
      const height = Math.min(menu.scrollHeight, maxHeight);
      const alignedLeft = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      const left = categoryMenuOpen && alignedLeft - width - 8 < 12
        ? Math.max(12, Math.min(alignedLeft, window.innerWidth - 2 * width - 20))
        : alignedLeft;
      const top = Math.max(12, Math.min(placeAbove ? rect.top - height - 8 : rect.bottom + 8, window.innerHeight - height - 12));
      let nextSubmenuPosition: { left: number; top: number; width: number; maxHeight: number } | null = null;
      if (categoryMenuOpen && activeCategory && submenuRef.current) {
        const submenu = submenuRef.current;
        const submenuMaxHeight = Math.max(120, Math.min(420, window.innerHeight - 24));
        const submenuHeight = Math.min(submenu.scrollHeight, submenuMaxHeight);
        const anchor = menu.querySelector<HTMLElement>('[data-reference-category="' + activeCategory + '"]');
        const anchorTop = anchor?.getBoundingClientRect().top ?? top;
        const submenuTop = Math.max(12, Math.min(anchorTop, window.innerHeight - submenuHeight - 12));
        const leftOfMenu = left - width - 8;
        const rightOfMenu = left + width + 8;
        const submenuLeft = leftOfMenu >= 12
          ? leftOfMenu
          : rightOfMenu + width <= window.innerWidth - 12
            ? rightOfMenu
            : Math.max(12, Math.min(leftOfMenu, window.innerWidth - width - 12));
        nextSubmenuPosition = { left: submenuLeft, top: submenuTop, width, maxHeight: submenuMaxHeight };
      }
      const layout = [left, top, width, maxHeight, nextSubmenuPosition?.left, nextSubmenuPosition?.top,
        nextSubmenuPosition?.width, nextSubmenuPosition?.maxHeight].join(',');
      if (layout !== lastLayout) {
        lastLayout = layout;
        setMenuPosition({ left, top, width, maxHeight });
        setSubmenuPosition(nextSubmenuPosition);
      }
      // Canvas panning and node animations move the anchor without a resize or scroll event.
      frame = requestAnimationFrame(updatePosition);
    };
    updatePosition();
    return () => cancelAnimationFrame(frame);
  }, [activeCategory, candidates, categoryMenuOpen, menuOpen, menuPlacement, promptMenuOpen, textNodes]);

  useEffect(() => {
    const reloadPrompts = () => {
      promptRequestRef.current += 1;
      setPromptSuggestions([]);
      setPromptPage(0);
      setPromptHasMore(false);
      setPromptLoading(false);
      setPromptLoaded(false);
      setPromptLoadError('');
    };
    window.addEventListener('prompt-library-change', reloadPrompts);
    return () => window.removeEventListener('prompt-library-change', reloadPrompts);
  }, []);

  useEffect(() => {
    if (!promptMenuOpen || promptLoaded || promptLoading) return;
    const requestId = ++promptRequestRef.current;
    setPromptLoading(true);
    fetch('/api/prompts?page=1&pageSize=15', { cache: 'no-store' })
      .then(async (response) => {
        const result = await response.json() as { prompts?: PromptSuggestion[]; hasMore?: boolean };
        if (!response.ok) throw new Error('无法读取提示词。');
        if (requestId !== promptRequestRef.current) return;
        setPromptSuggestions(result.prompts ?? []);
        setPromptHasMore(Boolean(result.hasMore));
        setPromptPage(1);
        setPromptLoaded(true);
        setPromptLoadError('');
      })
      .catch(() => {
        if (requestId === promptRequestRef.current) {
          setPromptLoaded(true);
          setPromptLoadError('无法读取提示词，请检查登录状态后重试。');
        }
      })
      .finally(() => {
        if (requestId === promptRequestRef.current) setPromptLoading(false);
      });
  }, [promptLoaded, promptLoading, promptMenuOpen]);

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
    if (serializePromptNode(editor, movableReferences) !== value || !prefixMatches) {
      renderPromptValue(editor, value, candidatesByName, fixedPrefix, fixedPrefixIcon, largeText, movableReferences);
      return;
    }
    for (const chip of editor.querySelectorAll<HTMLElement>('[data-prompt-reference]')) {
      const candidate = candidatesByName.get(chip.dataset.promptReference!.toLocaleLowerCase());
      const name = chip.querySelector<HTMLElement>('[data-prompt-reference-label]');
      if (candidate && name) {
        updateReferenceChipLabel(chip, name, candidate);
        updateReferenceChipUploadState(chip, candidate);
      }
    }
  }, [value, candidatesByName, fixedPrefix, fixedPrefixIcon, largeText, movableReferences]);

  const refreshMention = useCallback(() => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    const node = selection?.focusNode;
    if (!editor || !selection || !node || !editor.contains(node) || node.nodeType !== Node.TEXT_NODE) {
      slashRangeRef.current = null;
      slashQueryRef.current = null;
      setSlashQuery(null);
      mentionRangeRef.current = null;
      mentionQueryRef.current = null;
      setActiveCategory(null);
      setMentionQuery(null);
      return;
    }

    const textNode = node as Text;
    const caretOffset = selection.focusOffset;
    const prefix = textNode.data.slice(0, caretOffset);
    const slashMatch = enableSavedPrompts ? prefix.match(/\/([^/\n]{0,80})$/u) : null;
    if (slashMatch && !slashMatch[1].includes('@')) {
      const slashStart = caretOffset - slashMatch[0].length;
      if (slashStart === 0 || /\s/u.test(prefix[slashStart - 1] ?? '')) {
        const query = slashMatch[1];
        slashRangeRef.current = { node: textNode, start: slashStart, end: caretOffset, query };
        mentionRangeRef.current = null;
        mentionQueryRef.current = null;
        setMentionQuery(null);
        setActiveCategory(null);
        if (slashQueryRef.current !== query) setActiveOption(0);
        slashQueryRef.current = query;
        setSlashQuery(query);
        return;
      }
    }
    slashRangeRef.current = null;
    slashQueryRef.current = null;
    setSlashQuery(null);
    const match = prefix.match(/@([\p{L}\p{N}_-]{0,32})$/u);
    if (!match) {
      mentionRangeRef.current = null;
      mentionQueryRef.current = null;
      setActiveCategory(null);
      setMentionQuery(null);
      return;
    }

    const start = caretOffset - match[0].length;
    mentionRangeRef.current = { node: textNode, start, end: caretOffset, query: match[1] };
    if (mentionQueryRef.current !== match[1]) {
      setActiveOption(0);
      setActiveCategory(null);
      setActiveRootIndex(0);
    }
    mentionQueryRef.current = match[1];
    setMentionQuery(match[1]);
  }, [enableSavedPrompts]);

  const syncValue = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    onChange(serializePromptNode(editor, movableReferences), hasFixedPrefixChip(editor, fixedPrefix));
    refreshMention();
  }, [fixedPrefix, movableReferences, onChange, refreshMention]);

  const rememberCaret = useCallback(() => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || !editor.contains(selection.focusNode)) return;
    lastCaretRange.current = selection.getRangeAt(0).cloneRange();
  }, []);

  const insertAtCaret = useCallback((content: DocumentFragment, atCursor: boolean, moveReferences?: ReadonlySet<string>) => {
    const editor = editorRef.current;
    if (!editor || disabled || isComposingRef.current || !content.lastChild) return false;
    const selection = window.getSelection();
    const currentRange = atCursor && document.activeElement === editor && selection?.rangeCount
      ? selection.getRangeAt(0) : null;
    const savedRange = atCursor ? lastCaretRange.current : null;
    const previous = [currentRange, savedRange].find((range) => range && editor.contains(range.endContainer));
    const range = previous?.cloneRange() ?? document.createRange();
    if (!previous) range.selectNodeContents(editor);
    range.collapse(false);
    if (moveReferences?.size) {
      for (const chip of editor.querySelectorAll<HTMLElement>('[data-prompt-reference]')) {
        if (moveReferences.has(chip.dataset.promptReference!.toLocaleLowerCase())) chip.remove();
      }
    }
    const last = content.lastChild;
    range.insertNode(content);
    if (atCursor && selection) {
      editor.focus({ preventScroll: true });
      if (last instanceof HTMLElement && last.dataset.promptReference) {
        const spacer = document.createTextNode(' ');
        last.after(spacer);
        range.setStart(spacer, spacer.length);
      } else {
        range.setStartAfter(last);
      }
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      lastCaretRange.current = range.cloneRange();
    }
    syncValue();
    return true;
  }, [disabled, syncValue]);

  const insertPromptContent = useCallback((content: string) => {
    const text = promptHtmlToText(content);
    if (!text) return false;
    const fragment = document.createDocumentFragment();
    fragment.append(document.createTextNode(`${text}${/\s$/u.test(text) ? '' : ' '}`));
    return insertAtCaret(fragment, true);
  }, [insertAtCaret]);

  const insertSlashPrompt = useCallback((content: string) => {
    const editor = editorRef.current;
    const slashRange = slashRangeRef.current;
    const text = promptHtmlToText(content);
    if (disabled || !editor || !slashRange || !text || !editor.contains(slashRange.node)
      || slashRange.node.data.slice(slashRange.start, slashRange.end) !== `/${slashRange.query}`) return;

    const range = document.createRange();
    range.setStart(slashRange.node, slashRange.start);
    range.setEnd(slashRange.node, slashRange.end);
    range.deleteContents();
    const inserted = document.createTextNode(`${text}${/\s$/u.test(text) ? '' : ' '}`);
    range.insertNode(inserted);
    range.setStart(inserted, inserted.length);
    range.collapse(true);
    const selection = window.getSelection();
    editor.focus({ preventScroll: true });
    selection?.removeAllRanges();
    selection?.addRange(range);
    lastCaretRange.current = range.cloneRange();
    slashRangeRef.current = null;
    slashQueryRef.current = null;
    setSlashQuery(null);
    syncValue();
  }, [disabled, syncValue]);

  const loadMorePrompts = useCallback(async () => {
    if (promptLoading || !promptHasMore) return;
    const requestId = ++promptRequestRef.current;
    const nextPage = promptPage + 1;
    setPromptLoading(true);
    try {
      const response = await fetch(`/api/prompts?page=${nextPage}&pageSize=15`, { cache: 'no-store' });
      const result = await response.json() as { prompts?: PromptSuggestion[]; hasMore?: boolean };
      if (!response.ok) throw new Error('无法读取提示词。');
      if (requestId !== promptRequestRef.current) return;
      setPromptSuggestions((current) => [...current, ...(result.prompts ?? [])]);
      setPromptHasMore(Boolean(result.hasMore));
      setPromptPage(nextPage);
      setPromptLoadError('');
    } catch {
      // Keep the existing suggestions available when an additional page fails.
      setPromptLoadError('加载更多提示词失败，请重试。');
    } finally {
      if (requestId === promptRequestRef.current) setPromptLoading(false);
    }
  }, [promptHasMore, promptLoading, promptPage]);

  const chooseSlashPrompt = useCallback(async (prompt: PromptSuggestion) => {
    try {
      const response = await fetch(`/api/prompts/${encodeURIComponent(prompt.id)}`, { cache: 'no-store' });
      const result = await response.json() as { prompt?: { content: string } };
      if (response.ok && result.prompt) insertSlashPrompt(result.prompt.content);
    } catch {
      // The slash menu remains open so the user can choose another prompt.
    }
  }, [insertSlashPrompt]);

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
    insertReferences: (references, atCursor, moveReferences) => {
      const fragment = document.createDocumentFragment();
      for (const candidate of references) fragment.append(createReferenceChip(candidate, largeText, movableReferences));
      return insertAtCaret(fragment, atCursor, moveReferences);
    },
    insertTextReference: (reference) => {
      const fragment = document.createDocumentFragment();
      fragment.append(document.createTextNode(reference.content + ' '));
      if (!insertAtCaret(fragment, true)) return false;
      onTextNodeReference?.(reference);
      return true;
    },
    insertPromptContent,
    removeReferences: (referenceNames) => {
      const editor = editorRef.current;
      if (!editor || disabled || !referenceNames.length) return false;
      const names = new Set(referenceNames.map((name) => name.toLocaleLowerCase()));
      let changed = false;
      for (const chip of Array.from(editor.querySelectorAll<HTMLElement>('[data-prompt-reference]'))) {
        const name = chip.dataset.promptReference;
        if (!name || !names.has(name.toLocaleLowerCase())) continue;
        chip.remove();
        changed = true;
      }
      if (!changed) return false;
      rememberCaret();
      syncValue();
      return true;
    },
  }), [disabled, insertAtCaret, insertPromptContent, largeText, movableReferences, onTextNodeReference, rememberCaret, syncValue]);

  const insertReference = useCallback((candidate: PromptReferenceCandidate) => {
    const editor = editorRef.current;
    const mentionRange = mentionRangeRef.current;
    if (disabled || !editor || !mentionRange || !editor.contains(mentionRange.node)) return;

    const range = document.createRange();
    range.setStart(mentionRange.node, mentionRange.start);
    range.setEnd(mentionRange.node, mentionRange.end);
    range.deleteContents();

    const chip = createReferenceChip(candidate, largeText, movableReferences);
    const spacer = document.createTextNode(' ');
    range.insertNode(spacer);
    range.insertNode(chip);
    range.setStart(spacer, spacer.length);
    range.collapse(true);

    editor.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    rememberCaret();
    mentionRangeRef.current = null;
    mentionQueryRef.current = null;
    setActiveCategory(null);
    setMentionQuery(null);
    onChange(serializePromptNode(editor, movableReferences), hasFixedPrefixChip(editor, fixedPrefix));
  }, [disabled, fixedPrefix, largeText, movableReferences, onChange, rememberCaret]);

  const insertTextNode = useCallback((textNode: PromptTextNodeReference) => {
    const editor = editorRef.current;
    const mentionRange = mentionRangeRef.current;
    const content = textNode.content.trim();
    if (disabled || !editor || !mentionRange || !content || !editor.contains(mentionRange.node)) return;

    const range = document.createRange();
    range.setStart(mentionRange.node, mentionRange.start);
    range.setEnd(mentionRange.node, mentionRange.end);
    range.deleteContents();

    const text = document.createTextNode(content);
    const spacer = document.createTextNode(' ');
    range.insertNode(spacer);
    range.insertNode(text);
    range.setStart(spacer, spacer.length);
    range.collapse(true);

    editor.focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    rememberCaret();
    mentionRangeRef.current = null;
    mentionQueryRef.current = null;
    setActiveCategory(null);
    setMentionQuery(null);
    onChange(serializePromptNode(editor, movableReferences), hasFixedPrefixChip(editor, fixedPrefix));
    onTextNodeReference?.(textNode);
  }, [disabled, fixedPrefix, movableReferences, onChange, onTextNodeReference, rememberCaret]);

  const startReferenceDrag = (event: DragEvent<HTMLDivElement>) => {
    const chip = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-prompt-reference]') : null;
    if (disabled || !chip || !event.currentTarget.contains(chip)) return;
    draggedReference.current = chip;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-prompt-reference', chip.dataset.promptReference!);
    const grabX = Math.round(event.clientX - chip.getBoundingClientRect().left);
    event.dataTransfer.setDragImage(chip, grabX, -referenceDragPreviewGap);
  };

  const hideDropCaret = () => {
    if (dropCaret.current) dropCaret.current.hidden = true;
  };

  const previewReferenceDrop = (event: DragEvent<HTMLDivElement>) => {
    if (disabled || !draggedReference.current) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const marker = dropCaret.current;
    const range = getReferenceDropRange(event.currentTarget, event);
    if (!marker?.parentElement || !range) { hideDropCaret(); return; }
    const rect = range.getClientRects()[0];
    const next = range.startContainer.childNodes[range.startOffset];
    const previous = range.startContainer.childNodes[range.startOffset - 1];
    const adjacent = next instanceof HTMLElement ? next : previous instanceof HTMLElement ? previous : null;
    const line = rect ?? adjacent?.getBoundingClientRect();
    if (!line?.height) { hideDropCaret(); return; }
    const origin = marker.parentElement.getBoundingClientRect();
    const left = rect || adjacent === next ? line.left : line.right;
    marker.style.transform = `translate(${left - origin.left}px, ${line.top - origin.top}px)`;
    marker.style.height = `${line.height}px`;
    marker.hidden = false;
  };

  const dropReference = (event: DragEvent<HTMLDivElement>) => {
    const chip = draggedReference.current;
    const editor = event.currentTarget;
    if (disabled || !chip || !editor.contains(chip)) return;
    event.preventDefault();
    draggedReference.current = null;
    hideDropCaret();
    const range = getReferenceDropRange(editor, event);
    if (!range) return;
    range.insertNode(chip);
    editor.focus();
    range.setStartAfter(chip);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    syncValue();
    rememberCaret();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    // IME 用 Enter 确认中文候选字时，不应被素材菜单拦截。
    if (event.nativeEvent.isComposing || isComposingRef.current) return;
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.metaKey && !event.ctrlKey && !event.altKey
      && editorRef.current) {
      const target = adjacentPromptChipForDeletion(editorRef.current, event.key === 'Backspace');
      if (target) {
        event.preventDefault();
        event.stopPropagation();
        const parent = target.parentNode;
        const childIndex = parent ? Array.prototype.indexOf.call(parent.childNodes, target) : -1;
        if (!parent || childIndex < 0) return;
        target.remove();
        const range = document.createRange();
        range.setStart(parent, Math.min(childIndex, parent.childNodes.length));
        range.collapse(true);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        syncValue();
        rememberCaret();
        return;
      }
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && onSubmit) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (slashQuery !== null) {
      if (event.key === 'Escape') {
        event.preventDefault();
        slashRangeRef.current = null;
        slashQueryRef.current = null;
        setSlashQuery(null);
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && matchingPromptSuggestions.length) {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        setActiveOption((current) => (current + direction + matchingPromptSuggestions.length) % matchingPromptSuggestions.length);
      } else if ((event.key === 'Enter' || event.key === 'Tab') && matchingPromptSuggestions.length) {
        event.preventDefault();
        void chooseSlashPrompt(matchingPromptSuggestions[optionIndex]);
      }
      return;
    }
    if (mentionQuery !== null && isCategoryMenu) {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (activeCategory) {
          setActiveCategory(null);
          setActiveOption(0);
        } else {
          mentionQueryRef.current = null;
          setMentionQuery(null);
          mentionRangeRef.current = null;
        }
      } else if (activeCategory) {
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && activeCategoryOptionCount > 0) {
          event.preventDefault();
          const direction = event.key === 'ArrowDown' ? 1 : -1;
          setActiveOption((current) => (current + direction + activeCategoryOptionCount) % activeCategoryOptionCount);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          setActiveCategory(null);
          setActiveOption(0);
        } else if ((event.key === 'Enter' || event.key === 'Tab') && activeCategoryOptionCount > 0) {
          event.preventDefault();
          if (activeCategory === 'text') {
            insertTextNode(matchingTextNodes[optionIndex]);
          } else {
            const options = categoryCandidates[activeCategory];
            insertReference(options[optionIndex]);
          }
        }
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        setActiveRootIndex((rootIndex + direction + rootOptionCount) % rootOptionCount);
      } else {
        const directCandidate = directCandidates[rootIndex];
        const category = availableCategories[rootIndex - directCandidates.length];
        if (directCandidate && (event.key === 'Enter' || event.key === 'Tab')) {
          event.preventDefault();
          insertReference(directCandidate);
        } else if (category && (event.key === 'ArrowRight' || event.key === 'Enter')) {
          event.preventDefault();
          setActiveCategory(category.id);
          setActiveOption(0);
        }
      }
    } else if (mentionQuery !== null && matchingCandidates.length > 0) {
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
        setActiveCategory(null);
        mentionRangeRef.current = null;
      }
    }
  };

  const handleCompositionStart = (_event: CompositionEvent<HTMLDivElement>) => {
    isComposingRef.current = true;
    setIsComposing(true);
  };

  const handleCompositionEnd = () => {
    isComposingRef.current = false;
    syncValue();
    setIsComposing(false);
  };

  return (
    <div className={`relative ${expanded ? 'flex min-h-0 flex-1 flex-col' : ''} ${footer ? 'rounded-[14px] bg-black/30 transition-colors focus-within:bg-black/45' : ''}`}>
      {showPlaceholder ? <div aria-hidden="true"
        className={`pointer-events-none absolute z-10 text-muted ${integrated ? `left-0 ${fixedPrefix ? 'top-9' : 'top-2'}` : `left-3 ${fixedPrefix ? 'top-9' : 'top-2.5'}`} ${largeText ? 'text-[14px]' : integrated ? 'text-[13px]' : footer ? 'text-[14px]' : 'text-[12px]'} leading-[1.75]`}>
        {placeholder}
      </div> : null}
      <div
        ref={editorRef}
          className={`canvas-hover-scrollbar nodrag nowheel w-full overflow-y-auto whitespace-pre-wrap break-words leading-[1.75] text-[#e5e5e5] outline-none ${integrated ? `${expanded ? 'min-h-[min(320px,45dvh)] max-h-none flex-1' : 'min-h-[112px] max-h-52'} bg-transparent px-0 py-2 ${largeText ? 'text-[14px]' : 'text-[13px]'}` : `px-3 py-2.5 ${largeText ? 'text-[14px]' : 'text-[12px]'} ${footer ? 'min-h-28 max-h-48 rounded-t-[13px]' : `rounded-[11px] border border-white/[.13] bg-black/30 transition focus:border-white/45 focus:ring-2 focus:ring-white/[.08] ${compact ? 'min-h-20 max-h-36' : 'min-h-[112px]'}`}`}`}
        contentEditable={!disabled}
        suppressContentEditableWarning
        role="textbox"
        aria-label={ariaLabel}
        aria-placeholder={placeholder}
        aria-multiline="true"
        aria-controls={menuOpen ? listId : undefined}
        aria-activedescendant={menuOpen ? activeOptionId : undefined}
        onInput={() => { if (!disabled && !isComposingRef.current) { syncValue(); rememberCaret(); } }}
        onKeyDown={handleKeyDown}
        onKeyUp={(event) => { rememberCaret(); if (event.key !== 'Escape') refreshMention(); }}
        onMouseUp={() => { rememberCaret(); refreshMention(); }}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        onDragStart={movableReferences ? startReferenceDrag : undefined}
        onDragOver={movableReferences ? previewReferenceDrop : undefined}
        onDragLeave={movableReferences ? (event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) hideDropCaret();
        } : undefined}
        onDrop={movableReferences ? dropReference : undefined}
        onDragEnd={movableReferences ? () => { draggedReference.current = null; hideDropCaret(); } : undefined}
        onBlur={() => { rememberCaret(); mentionQueryRef.current = null; setMentionQuery(null); setActiveCategory(null); mentionRangeRef.current = null; slashQueryRef.current = null; setSlashQuery(null); slashRangeRef.current = null; }}
      />
      {movableReferences ? <div ref={dropCaret} hidden aria-hidden="true" className="pointer-events-none absolute top-0 left-0 z-10 w-0.5 bg-caret" /> : null}
      {footer}

      {promptMenuOpen ? createPortal(
        <div ref={menuRef} id={listId} data-prompt-reference-menu
          className="canvas-hover-scrollbar nodrag nopan nowheel fixed z-[110] flex flex-col overflow-hidden rounded-[13px] bg-[#202020] p-1.5 text-[#ededed] shadow-[0_16px_40px_rgba(0,0,0,.5)]"
          style={menuPosition ?? { visibility: 'hidden', left: 0, top: 0, width: 360, maxHeight: 300 }}
          role="listbox" aria-label="选择提示词" onMouseDown={(event) => event.preventDefault()}>
          <div className="canvas-hover-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {matchingPromptSuggestions.map((prompt, index) => (
              <button key={prompt.id} id={listId + '-prompt-' + index} type="button" role="option" tabIndex={-1}
                aria-selected={index === optionIndex} onMouseEnter={() => setActiveOption(index)} onClick={() => void chooseSlashPrompt(prompt)}
                className={`flex min-h-12 w-full flex-col justify-center rounded-[9px] px-2.5 py-2 text-left transition-colors ${index === optionIndex ? 'bg-white/[.1]' : 'hover:bg-white/[.07]'}`}>
                <span className="block truncate text-[13px] font-normal text-[#e4e4e4]">{prompt.name}</span>
                <span className="mt-0.5 block truncate text-[11px] text-[#929292]" title={prompt.description}>{prompt.description || '暂无描述'}</span>
              </button>
            ))}
            {promptLoading && !promptSuggestions.length ? <div role="status" className="flex min-h-16 items-center justify-center gap-2 text-[12px] text-muted"><LoaderCircle size={14} className="animate-spin" />正在加载提示词</div> : null}
            {promptLoaded && !matchingPromptSuggestions.length ? <div className="grid min-h-20 place-content-center justify-items-center gap-1.5 text-[12px] text-muted">
              <FileIcon size={20} aria-hidden="true" />{promptLoadError || (promptSuggestions.length ? '没有匹配的提示词' : '还没有提示词')}
            </div> : null}
            {promptLoadError && matchingPromptSuggestions.length ? <p role="alert" className="px-2 py-1 text-[11px] text-[#aaa]">{promptLoadError}</p> : null}
          </div>
          {promptHasMore ? <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => void loadMorePrompts()} disabled={promptLoading}
            className="mx-auto mt-1 flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-[#999] transition-colors hover:bg-white/[.07] hover:text-[#ddd] disabled:opacity-50">
            {promptLoading ? <LoaderCircle size={13} className="animate-spin" /> : <ChevronDown size={14} />}展示更多
          </button> : null}
        </div>, document.body,
      ) : null}

      {menuOpen && categoryMenuOpen ? createPortal(
        <>
          <div ref={menuRef} id={listId} data-prompt-reference-menu
            className="canvas-hover-scrollbar nodrag nopan nowheel fixed z-[110] overflow-y-auto overscroll-contain rounded-[20px] bg-[#252525] p-2 text-[#ededed] shadow-[0_16px_40px_rgba(0,0,0,.48)]"
            style={menuPosition ?? { visibility: 'hidden', left: 0, top: 0, width: 248, maxHeight: 420 }}
            role="menu" aria-label="添加参考" onMouseDown={(event) => event.preventDefault()}>
            {directCandidates.length ? (
              <div role="group" aria-labelledby={listId + '-uploads'} className="mb-1.5 border-b border-white/10 pb-1.5">
                <div id={listId + '-uploads'} className="px-3 pb-1 pt-1.5 text-[13px] leading-6 text-[#a1a1a1]">对话上传</div>
                {directCandidates.map((candidate, index) => (
                  <ReferenceMediaMenuItem key={candidate.nodeId} candidate={candidate} id={listId + '-root-' + index}
                    group="direct" active={activeCategory === null && rootIndex === index}
                    onHighlight={() => {
                      setActiveCategory(null);
                      setActiveRootIndex(index);
                    }} onChoose={() => insertReference(candidate)} />
                ))}
              </div>
            ) : null}
            <div className="px-3 pb-1 pt-1.5 text-[13px] leading-6 text-[#a1a1a1]">画布节点</div>
            {availableCategories.map((category, index) => {
              const CategoryIcon = category.icon;
              const categoryIndex = directCandidates.length + index;
              const isActive = activeCategory === category.id;
              const isKeyboardActive = activeCategory === null && rootIndex === categoryIndex;
              return (
                <button key={category.id} id={listId + '-root-' + categoryIndex} type="button"
                  data-reference-category={category.id} role="menuitem" tabIndex={-1}
                  aria-haspopup="listbox" aria-expanded={isActive}
                  aria-controls={isActive ? listId + '-submenu' : undefined}
                  className={`flex min-h-[52px] w-full items-center gap-4 rounded-[13px] px-3 text-left ${largeText ? 'text-[14px]' : 'text-[15px]'} font-medium transition-colors focus-visible:outline-2 focus-visible:outline-white `
                    + (isActive || isKeyboardActive ? 'bg-white/[.1]' : 'hover:bg-white/[.08]')}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => {
                    setActiveCategory(category.id);
                    setActiveRootIndex(categoryIndex);
                    setActiveOption(0);
                  }}
                  onClick={() => {
                    setActiveCategory(category.id);
                    setActiveRootIndex(categoryIndex);
                    setActiveOption(0);
                  }}>
                  <CategoryIcon size={20} strokeWidth={2} aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate">{category.label}</span>
                  <ChevronRight size={18} className="shrink-0 text-[#a8a8a8]" aria-hidden="true" />
                </button>
              );
            })}
          </div>
          {activeCategory ? (
            <div ref={submenuRef} id={listId + '-submenu'} className="canvas-hover-scrollbar nodrag nopan nowheel fixed z-[111] max-h-[min(420px,70dvh)] overflow-y-auto overscroll-contain rounded-[20px] bg-[#252525] p-2 text-[#ededed] shadow-[0_16px_40px_rgba(0,0,0,.48)]"
              style={submenuPosition ?? { visibility: 'hidden', left: 0, top: 0, width: 248, maxHeight: 420 }}
              role="listbox" aria-label={'选择' + (activeCategoryLabel ?? '参考素材')}
              onMouseDown={(event) => event.preventDefault()}>
              {activeCategory === 'text' ? matchingTextNodes.map((node, index) => (
                <button key={node.nodeId} id={listId + '-option-' + index} type="button"
                  className={'flex min-h-[52px] w-full items-center gap-3 rounded-[12px] px-3 text-left text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-white '
                    + (index === optionIndex ? 'bg-white/[.1]' : 'hover:bg-white/[.08]')}
                  role="option" tabIndex={-1} aria-selected={index === optionIndex}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setActiveOption(index)}
                  onClick={() => insertTextNode(node)}>
                  <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-white/[.08] text-[#b8b8b8]">
                    <Type size={18} aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1 truncate" title={node.title}>{node.title}</span>
                </button>
              )) : activeMediaCandidates.map((candidate, index) => (
                <ReferenceMediaMenuItem key={candidate.nodeId + '-' + index} candidate={candidate} id={listId + '-option-' + index}
                  group="category" active={index === optionIndex} onHighlight={() => setActiveOption(index)}
                  onChoose={() => insertReference(candidate)} />
              ))}
              {activeCategoryOptionCount === 0 ? (
                <div role="status" className={`px-3 py-3 leading-5 text-[#a1a1a1] ${largeText ? 'text-[14px]' : 'text-[12px]'}`}>
                  {activeCategory === 'text' ? '当前画布没有可引用的文本节点' : emptyHint}
                </div>
              ) : null}
            </div>
          ) : null}
        </>, document.body,
      ) : null}
      {!isCategoryMenu && menuOpen && !promptMenuOpen ? createPortal(
        <div ref={menuRef} id={listId} data-prompt-reference-menu
          className="canvas-hover-scrollbar nodrag nopan nowheel fixed z-[110] overflow-y-auto overscroll-contain rounded-[12px] border border-white/[.16] bg-[#191919] p-1.5 text-[#ededed] shadow-[0_16px_40px_rgba(0,0,0,.55)]"
          style={menuPosition ?? { visibility: 'hidden', left: 0, top: 0, width: 360 }}
          role={matchingCandidates.length ? 'listbox' : 'status'} aria-label="选择引用素材"
          onMouseDown={(event) => event.preventDefault()}>
          {matchingCandidates.length ? matchingCandidates.map((candidate, index) => (
            <button
              key={candidate.nodeId}
              id={`${listId}-${index}`}
              type="button"
                  className={`flex min-h-11 w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left ${largeText ? 'text-[14px]' : ''} transition ${index === activeOption ? 'bg-white/[.12]' : 'hover:bg-white/[.08]'}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === activeOption}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertReference(candidate)}
            >
              {candidate.mediaKind === 'image' ? (
                <img className="h-8 w-8 shrink-0 rounded-[6px] border border-white/[.12] object-cover" src={getImagePreviewUrl(candidate)} alt="" />
              ) : candidate.mediaKind === 'video' && candidate.url ? (
                <ReferenceVideoThumbnail posterUrl={candidate.posterUrl} className="size-8 rounded-[6px] border border-white/[.12]" />
              ) : (
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-[6px] border border-white/[.12] bg-white/[.06] text-muted ${largeText ? 'text-[14px]' : 'text-[8px]'}`}>{mediaKindLabels[candidate.mediaKind]}</span>
              )}
              <span className="min-w-0 flex-1">
                <span className={`block truncate font-medium text-white ${largeText ? 'text-[14px]' : 'text-[11px]'}`}>{candidate.referenceName}</span>
                <span className={`mt-0.5 block truncate text-muted ${largeText ? 'text-[14px]' : 'text-[10px]'}`}>{candidate.fileName}</span>
              </span>
              <span className={`text-muted ${largeText ? 'text-[14px]' : 'text-[10px]'}`}>↵</span>
            </button>
          )) : <div className={`px-1.5 py-1 leading-5 text-muted ${largeText ? 'text-[14px]' : 'text-[10px]'}`}>{candidates.some((candidate) => candidate.referenceName && candidate.referenceName.toLocaleLowerCase().includes((mentionQuery ?? '').toLocaleLowerCase()))
            ? '该素材暂不可引用或名称重复'
            : emptyHint}</div>}
        </div>, document.body,
      ) : null}
    </div>
  );
}
