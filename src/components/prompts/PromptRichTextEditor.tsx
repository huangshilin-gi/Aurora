'use client';

import { useLayoutEffect, useRef } from 'react';
import { Bold, Code2, Italic, List, ListOrdered, Quote, Underline } from 'lucide-react';
import { sanitizePromptHtml } from '@/features/prompts/content';
import styles from './PromptLibrary.module.css';

const actions = [
  { command: 'bold', label: '加粗', icon: Bold },
  { command: 'italic', label: '斜体', icon: Italic },
  { command: 'underline', label: '下划线', icon: Underline },
  { command: 'insertUnorderedList', label: '项目符号列表', icon: List },
  { command: 'insertOrderedList', label: '编号列表', icon: ListOrdered },
  { command: 'formatBlock', value: 'blockquote', label: '引用', icon: Quote },
  { command: 'formatBlock', value: 'pre', label: '代码块', icon: Code2 },
];

export function PromptRichTextEditor({ value, onChange, disabled, placeholder }: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder: string;
}) {
  const editor = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!editor.current) return;
    const safeHtml = sanitizePromptHtml(value);
    if (editor.current.innerHTML !== safeHtml) editor.current.innerHTML = safeHtml;
  }, [value]);

  const runCommand = (command: string, commandValue?: string) => {
    if (disabled || !editor.current) return;
    editor.current.focus();
    document.execCommand(command, false, commandValue);
    onChange(sanitizePromptHtml(editor.current.innerHTML));
  };

  return (
    <div className={styles.richEditor}>
      <div className={styles.richToolbar} role="toolbar" aria-label="提示词格式">
        {actions.map(({ command, value: commandValue, label, icon: Icon }) => (
          <button key={label} type="button" className={styles.richToolButton} aria-label={label} title={label}
            disabled={disabled} onMouseDown={(event) => event.preventDefault()} onClick={() => runCommand(command, commandValue)}>
            <Icon size={17} aria-hidden="true" />
          </button>
        ))}
      </div>
      <div ref={editor} className={styles.richContent} contentEditable={!disabled} role="textbox" aria-label="提示词内容"
        aria-multiline="true" data-placeholder={placeholder} suppressContentEditableWarning
        onInput={(event) => onChange(sanitizePromptHtml(event.currentTarget.innerHTML))}
        onBlur={(event) => onChange(sanitizePromptHtml(event.currentTarget.innerHTML))}
        onPaste={(event) => {
          event.preventDefault();
          const text = event.clipboardData.getData('text/plain');
          document.execCommand('insertText', false, text);
          if (editor.current) onChange(sanitizePromptHtml(editor.current.innerHTML));
        }} />
    </div>
  );
}
