'use client';

import { ChevronDown } from 'lucide-react';

const selectClassName = 'nodrag nowheel h-10 w-full appearance-none rounded-[10px] border border-white/[.14] bg-surface px-3 pr-9 text-xs text-[#e7e9eb] outline-none transition focus:border-white/50 focus:ring-2 focus:ring-white/[.08]';
export function ConfigSelect({
  label,
  value,
  placeholder,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  placeholder?: string;
  options: Array<{ label: string; value: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <label className="relative block min-w-0">
      <span className="mb-1.5 block text-[10px] font-medium tracking-[.08em] text-muted">{label}</span>
      <select className={`${selectClassName} disabled:cursor-wait disabled:opacity-50`} value={value} onChange={(event) => onChange(event.target.value)} aria-label={label} disabled={disabled}>
        {placeholder ? <option value="">{placeholder}</option> : null}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 bottom-3 text-muted" size={14} aria-hidden="true" />
    </label>
  );
}
