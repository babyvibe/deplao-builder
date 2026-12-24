import React, { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { FormFieldContext } from './label';

/** Shared look of every text control (Select mirrors this string). Height comes from `controlSize`. */
export const CONTROL_CLASSES =
  'w-full min-w-0 rounded-lg border border-input bg-field text-sm text-foreground ' +
  'placeholder:text-subtle-foreground transition-[color,background-color,border-color,box-shadow] duration-150 ' +
  'hover:border-border-strong focus-visible:outline-none focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 ' +
  'disabled:cursor-not-allowed disabled:opacity-50 read-only:border-border read-only:bg-muted';

export const INVALID_CLASSES =
  'border-destructive hover:border-destructive focus-visible:border-destructive focus-visible:ring-destructive/20';

/** Height and padding per control size: `md` is the default 2.5rem (40px). */
export const CONTROL_HEIGHT = {
  sm: 'h-9 px-3.5',
  md: 'h-10 px-4',
  lg: 'h-11 px-4 text-15',
} as const;

export type ControlSize = keyof typeof CONTROL_HEIGHT;

/** Assigns a node to a forwarded ref (callback or object ref). */
function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as React.MutableRefObject<T | null>).current = value;
}

/**
 * Character counter shown from 80 % of `limit`. It never sets `maxLength`: typing past the
 * limit is allowed, the counter turns red and the save check reports it. The line is kept
 * in the layout (`invisible`) so the field does not jump when the counter appears.
 * On its own (exported) for a field that has a row under it already: put it in that row and leave `limit` out.
 */
export function LimitCounter({ length, limit, className }: { length: number; limit: number; className?: string }) {
  const visible = length >= limit * 0.8;
  const over = length > limit;
  return (
    <span
      className={cn(
        'self-end text-13 tabular-nums',
        over ? 'text-destructive' : 'text-muted-foreground',
        !visible && 'invisible',
        className,
      )}
      aria-hidden={!visible || undefined}
    >
      {length}/{limit}
    </span>
  );
}

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** Error state: destructive border and destructive focus ring; also sets `aria-invalid`. */
  invalid?: boolean;
  /** Control height: `sm` 36px, `md` 40px (default), `lg` 44px with 15px text. */
  controlSize?: ControlSize;
  /** Icon drawn inside the field, left side (`size-4`, muted). The text gets `pl-9`. */
  leftIcon?: React.ReactNode;
  /** Element drawn inside the field, right side (a unit, a button). The text gets `pr-10`. */
  rightSlot?: React.ReactNode;
  /** Class for the wrapper that holds the icon or the counter (the input keeps `className`). */
  wrapperClassName?: string;
  /** Shows `n/limit` under the field from 80 % of the limit. Does not set `maxLength`. */
  limit?: number;
}

/**
 * Native `<input>` with the kit look. Height 40px by default; pair with `FormField` for
 * label, hint and error (the field's error state reaches the input through context).
 */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      invalid = false,
      controlSize = 'md',
      leftIcon,
      rightSlot,
      wrapperClassName,
      limit,
      value,
      defaultValue,
      onChange,
      'aria-invalid': ariaInvalid,
      'aria-describedby': ariaDescribedBy,
      ...props
    },
    ref,
  ) => {
    const field = useContext(FormFieldContext);
    const isControlled = value !== undefined;
    const [typedLength, setTypedLength] = useState(() => String(defaultValue ?? '').length);
    const length = isControlled ? String(value ?? '').length : typedLength;
    const overLimit = limit != null && length > limit;
    const isInvalid = invalid || overLimit || !!field?.invalid;

    const input = (
      <input
        ref={ref}
        value={value}
        defaultValue={defaultValue}
        onChange={(event) => {
          if (!isControlled) setTypedLength(event.target.value.length);
          onChange?.(event);
        }}
        aria-invalid={isInvalid ? true : ariaInvalid}
        aria-describedby={ariaDescribedBy ?? field?.describedById}
        className={cn(
          CONTROL_CLASSES,
          CONTROL_HEIGHT[controlSize],
          'file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground',
          leftIcon != null && 'pl-9',
          rightSlot != null && 'pr-10',
          isInvalid && INVALID_CLASSES,
          className,
        )}
        {...props}
      />
    );

    if (leftIcon == null && rightSlot == null && limit == null) return input;

    const decorated =
      leftIcon != null || rightSlot != null ? (
        <div className="relative min-w-0">
          {leftIcon != null && (
            <span
              className="pointer-events-none absolute left-3 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center text-muted-foreground"
              aria-hidden="true"
            >
              {leftIcon}
            </span>
          )}
          {input}
          {rightSlot != null && <span className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center">{rightSlot}</span>}
        </div>
      ) : (
        input
      );

    if (limit == null) {
      return <div className={cn('relative min-w-0', wrapperClassName)}>{decorated}</div>;
    }
    return (
      <div className={cn('flex min-w-0 flex-col gap-1', wrapperClassName)}>
        {decorated}
        <LimitCounter length={length} limit={limit} />
      </div>
    );
  },
);
Input.displayName = 'Input';

export interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  /** Error state: destructive border and destructive focus ring; also sets `aria-invalid`. */
  invalid?: boolean;
  /** Grow with the content (measured via `scrollHeight`); disables the manual resize handle. */
  autoResize?: boolean;
  /** With `autoResize`, stop growing after this many rows and scroll instead. */
  maxRows?: number;
  /** Shows `n/limit` under the field from 80 % of the limit. Does not set `maxLength`. */
  limit?: number;
}

/** Native `<textarea>` with the kit look. Default `min-h-20`, vertically resizable. */
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  (
    {
      className,
      invalid = false,
      autoResize = false,
      maxRows,
      limit,
      onInput,
      onChange,
      value,
      defaultValue,
      'aria-invalid': ariaInvalid,
      'aria-describedby': ariaDescribedBy,
      ...props
    },
    ref,
  ) => {
    const innerRef = useRef<HTMLTextAreaElement | null>(null);
    const field = useContext(FormFieldContext);
    const isControlled = value !== undefined;
    const [typedLength, setTypedLength] = useState(() => String(defaultValue ?? '').length);
    const length = isControlled ? String(value ?? '').length : typedLength;
    const overLimit = limit != null && length > limit;
    const isInvalid = invalid || overLimit || !!field?.invalid;

    const mergedRef = useCallback(
      (node: HTMLTextAreaElement | null) => {
        innerRef.current = node;
        assignRef(ref, node);
      },
      [ref],
    );

    const resize = useCallback(() => {
      const el = innerRef.current;
      if (!el) return;
      // Collapse first so scrollHeight reflects the content, not the previous height.
      el.style.height = 'auto';
      if (el.scrollHeight === 0) return; // not rendered (display: none)

      const style = window.getComputedStyle(el);
      const borderY = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
      let next = el.scrollHeight + borderY; // box-sizing: border-box
      let overflow = 'hidden';

      if (maxRows && maxRows > 0) {
        const parsedLineHeight = parseFloat(style.lineHeight);
        const lineHeight = Number.isFinite(parsedLineHeight) ? parsedLineHeight : parseFloat(style.fontSize) * 1.2;
        const paddingY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        const max = lineHeight * maxRows + paddingY + borderY;
        if (next > max) {
          next = max;
          overflow = 'auto';
        }
      }

      el.style.height = `${Math.ceil(next)}px`;
      el.style.overflowY = overflow;
    }, [maxRows]);

    // Re-measure on controlled value changes (including programmatic clears).
    // The cleanup clears the inline height when autoResize is turned off or on unmount,
    // so a caller's own `style.height` is never touched while autoResize is false.
    useLayoutEffect(() => {
      if (!autoResize) return undefined;
      resize();
      const el = innerRef.current;
      return () => {
        if (el) {
          el.style.height = '';
          el.style.overflowY = '';
        }
      };
    }, [autoResize, resize, value, defaultValue]);

    const handleInput = (event: React.FormEvent<HTMLTextAreaElement>) => {
      onInput?.(event);
      if (autoResize) resize();
    };

    const textarea = (
      <textarea
        ref={mergedRef}
        value={value}
        defaultValue={defaultValue}
        onInput={handleInput}
        onChange={(event) => {
          if (!isControlled) setTypedLength(event.target.value.length);
          onChange?.(event);
        }}
        aria-invalid={isInvalid ? true : ariaInvalid}
        aria-describedby={ariaDescribedBy ?? field?.describedById}
        className={cn(
          CONTROL_CLASSES,
          'h-auto min-h-[5.5rem] px-4 py-2.5 leading-[1.55]',
          autoResize ? 'resize-none' : 'resize-y',
          isInvalid && INVALID_CLASSES,
          className,
        )}
        {...props}
      />
    );

    if (limit == null) return textarea;
    return (
      <div className="flex min-w-0 flex-col gap-1">
        {textarea}
        <LimitCounter length={length} limit={limit} />
      </div>
    );
  },
);
Textarea.displayName = 'Textarea';
