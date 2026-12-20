import React, { useState, useRef } from 'react';
import { tr } from '../../../../shared/i18n';
import { Input } from '@/components/ui';

/** Records a key combination for a label shortcut, plus helpers to parse and match it. */
// ─── Keyboard Shortcut Input ──────────────────────────────────────────────────
interface KeyboardShortcutInputProps {
  value: string;
  onChange: (shortcut: string) => void;
  placeholder?: string;
}

export function KeyboardShortcutInput({ value, onChange, placeholder }: KeyboardShortcutInputProps) {
  const [isRecording, setIsRecording] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isRecording) return;
    
    e.preventDefault();
    e.stopPropagation();
    
    // Build shortcut string
    const parts: string[] = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    
    // Add the main key (skip modifier keys themselves)
    const key = e.key;
    if (!['Control', 'Alt', 'Shift', 'Meta'].includes(key)) {
      // Normalize key name
      let keyName = key.length === 1 ? key.toUpperCase() : key;
      if (keyName === ' ') keyName = 'Space';
      parts.push(keyName);
      
      // Set the shortcut
      onChange(parts.join(' + '));
      setIsRecording(false);
    }
  };

  const handleFocus = () => {
    setIsRecording(true);
  };

  const handleBlur = () => {
    setIsRecording(false);
  };

  const clearShortcut = () => {
    onChange('');
    setIsRecording(false);
  };

  return (
    <div className="relative">
      <Input
        ref={inputRef}
        value={value}
        readOnly
        onKeyDown={handleKeyDown}
        onFocus={handleFocus}
        onBlur={handleBlur}
        placeholder={placeholder || tr('Click để ghi phím tắt...')}
        className={isRecording ? 'cursor-pointer border-primary ring-2 ring-primary/30' : 'cursor-pointer'}
        rightSlot={value ? (
          <button
            type="button"
            onClick={clearShortcut}
            className="press-sm flex size-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
            title={tr('Xóa phím tắt')}
            aria-label={tr('Xóa phím tắt')}
          >
            <svg width="0.875rem" height="0.875rem" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        ) : undefined}
      />
    </div>
  );
}

// ─── Parse and match shortcuts ────────────────────────────────────────────────
export function parseShortcut(shortcut: string): { ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; key: string } | null {
  if (!shortcut) return null;
  
  const parts = shortcut.split(' + ').map(p => p.trim());
  const result = { ctrl: false, alt: false, shift: false, meta: false, key: '' };
  
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') result.ctrl = true;
    else if (lower === 'alt') result.alt = true;
    else if (lower === 'shift') result.shift = true;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command') result.meta = true;
    else result.key = part;
  }
  
  return result.key ? result : null;
}

export function matchesShortcut(e: KeyboardEvent, shortcut: string): boolean {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return false;
  
  if (e.ctrlKey !== parsed.ctrl) return false;
  if (e.altKey !== parsed.alt) return false;
  if (e.shiftKey !== parsed.shift) return false;
  if (e.metaKey !== parsed.meta) return false;
  
  const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return key === parsed.key || e.key === parsed.key;
}
