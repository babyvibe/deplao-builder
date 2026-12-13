import React, { useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { appLocale } from '../../../shared/i18n/runtime';
import { tr } from '../../../shared/i18n';
import { Button } from './button';
import { CONTROL_CLASSES, CONTROL_HEIGHT, INVALID_CLASSES, Input, type ControlSize, type InputProps } from './input';
import { Popover } from './popover';
import * as U from './date-input-utils';

export type DateInputType = 'date' | 'time' | 'datetime-local' | 'month';

export interface DateInputProps extends Omit<InputProps, 'type' | 'leftIcon' | 'rightSlot' | 'limit'> {
  /** Picker kind. Default `date`. */
  type?: DateInputType;
  /** Called with the new value only. Preferred in new code. */
  onValueChange?: (value: string) => void;
}

// ─── Icons ────────────────────────────────────────────────────────────────────
function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

const CalendarGlyph = () => (
  <Glyph>
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <path d="M16 2v4M8 2v4M3 10h18" />
  </Glyph>
);
const ClockGlyph = () => (
  <Glyph>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 6v6l4 2" />
  </Glyph>
);
const ChevronLeftGlyph = () => (
  <Glyph>
    <path d="m15 18-6-6 6-6" />
  </Glyph>
);
const ChevronRightGlyph = () => (
  <Glyph>
    <path d="m9 18 6-6-6-6" />
  </Glyph>
);
const ChevronDownGlyph = () => (
  <Glyph>
    <path d="m6 9 6 6 6-6" />
  </Glyph>
);

/** Pressing inside the panel or on the trigger must not move focus out of the text field. */
function keepFocus(event: React.MouseEvent) {
  event.preventDefault();
}

/** Assigns a node to a forwarded ref (callback or object ref). */
function assignRef<T>(ref: React.Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as React.MutableRefObject<T | null>).current = value;
}

/**
 * Text draft of one field. Typing changes only the draft: the value moves on blur or Enter.
 * A typed text that does not parse, or is out of range, keeps the old value and shows the error
 * (no `onCommit`). The error clears on the next keystroke.
 */
function useTextDraft(
  value: string,
  parse: (text: string) => string | null,
  format: (value: string) => string,
  check: (value: string) => boolean,
  commit: (value: string) => void,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState(false);

  // A value changed from outside (or committed) replaces what was typed.
  useEffect(() => {
    setDraft(null);
    setError(false);
  }, [value]);

  /** Commits the draft. Returns false when the text is wrong (the error is shown). */
  const flush = (): boolean => {
    if (draft === null) return true;
    const text = draft.trim();
    if (!text) {
      setDraft(null);
      setError(false);
      commit('');
      return true;
    }
    const next = parse(text);
    if (next === null || !check(next)) {
      setError(true);
      return false;
    }
    setDraft(null);
    setError(false);
    commit(next);
    return true;
  };

  return {
    draft,
    error,
    shown: draft ?? format(value),
    change: (text: string) => {
      setDraft(text);
      setError(false);
    },
    clearDraft: () => {
      setDraft(null);
      setError(false);
    },
    flush,
  };
}

// ─── Calendar panel ───────────────────────────────────────────────────────────
interface CalendarPanelProps {
  /** Keyboard cursor; its month is the month shown. */
  cursor: string;
  /** Current value (date part), or ''. */
  selected: string;
  min?: string;
  max?: string;
  locale: string;
  allowClear: boolean;
  onPick: (iso: string) => void;
  onNavigate: (months: number) => void;
  onClear: () => void;
}

function CalendarPanel({ cursor, selected, min, max, locale, allowClear, onPick, onNavigate, onClear }: CalendarPanelProps) {
  const today = U.todayIso();
  const now = new Date();
  const view = U.parseIsoDate(cursor) ?? { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  const monthKey = U.monthIso(view.year, view.month);
  const grid = U.buildMonthGrid(view.year, view.month);
  const weekdays = U.weekdayLabels(locale);
  const todayAllowed = U.inRange(today, min, max);

  return (
    <div className="w-[18.5rem] p-1">
      <div className="flex items-center justify-between pb-2">
        <Button variant="ghost" size="icon-sm" aria-label={tr('Tháng trước')} onClick={() => onNavigate(-1)}>
          <ChevronLeftGlyph />
        </Button>
        <span className="text-sm font-semibold text-foreground">{U.formatMonthTitle(view.year, view.month, locale)}</span>
        <Button variant="ghost" size="icon-sm" aria-label={tr('Tháng sau')} onClick={() => onNavigate(1)}>
          <ChevronRightGlyph />
        </Button>
      </div>
      <div className="grid grid-cols-7 text-center">
        {weekdays.map((label, index) => (
          <span key={index} className="py-1 text-13 text-muted-foreground">
            {label}
          </span>
        ))}
        {grid.map((iso) => {
          const outside = iso.slice(0, 7) !== monthKey;
          const disabled = !U.inRange(iso, min, max);
          const isSelected = iso === selected;
          const isToday = iso === today;
          const isCursor = iso === cursor;
          return (
            <button
              key={iso}
              type="button"
              tabIndex={-1}
              disabled={disabled}
              aria-label={U.formatDateIso(iso, locale)}
              aria-pressed={isSelected}
              onClick={() => onPick(iso)}
              className={cn(
                'flex h-9 items-center justify-center rounded-lg text-sm tabular-nums transition-[background-color,color] duration-150',
                'disabled:cursor-not-allowed disabled:opacity-40',
                outside ? 'text-muted-foreground' : 'text-foreground',
                !isSelected && !disabled && 'hover:bg-muted',
                isToday && !isSelected && 'text-primary ring-1 ring-inset ring-primary',
                isCursor && !isSelected && 'bg-muted',
                isSelected && 'bg-primary text-white hover:bg-primary-hover',
              )}
            >
              {Number(iso.slice(8))}
            </button>
          );
        })}
      </div>
      <div className="mt-1 flex items-center justify-between">
        <Button variant="ghost" size="sm" className="text-primary" disabled={!todayAllowed} onClick={() => onPick(today)}>
          {tr('Hôm nay')}
        </Button>
        {allowClear && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            {tr('Xoá')}
          </Button>
        )}
      </div>
    </div>
  );
}

// ─── Date field (text + calendar) ─────────────────────────────────────────────
interface DateFieldProps {
  id?: string;
  value: string;
  min?: string;
  max?: string;
  locale: string;
  placeholder?: string;
  controlSize: ControlSize;
  invalid: boolean;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  autoFocus?: boolean;
  className?: string;
  wrapperClassName?: string;
  inputProps: React.InputHTMLAttributes<HTMLInputElement>;
  inputRef?: (node: HTMLInputElement | null) => void;
  onCommit: (iso: string) => void;
}

function DateField({
  id,
  value,
  min,
  max,
  locale,
  placeholder,
  controlSize,
  invalid,
  disabled,
  readOnly,
  required,
  autoFocus,
  className,
  wrapperClassName,
  inputProps,
  inputRef,
  onCommit,
}: DateFieldProps) {
  const { onBlur, onKeyDown, onClick, ...restInput } = inputProps;
  const anchorRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(() => value || U.todayIso());
  const interactive = !disabled && !readOnly;
  const field = useTextDraft(
    value,
    (text) => U.parseDateText(text, locale),
    (iso) => U.formatDateIso(iso, locale),
    (iso) => U.inRange(iso, min, max),
    onCommit,
  );

  const openPanel = () => {
    if (!interactive) return;
    const typed = field.draft === null ? null : U.parseDateText(field.draft, locale);
    setCursor(typed ?? (value || U.todayIso()));
    setOpen(true);
  };

  const pick = (iso: string) => {
    if (!U.inRange(iso, min, max)) return;
    field.clearDraft();
    setOpen(false);
    onCommit(iso);
  };

  const clear = () => {
    field.clearDraft();
    setOpen(false);
    onCommit('');
  };

  /** Moves the keyboard cursor; a typed text is replaced by the cursor day. */
  const move = (days: number, months = 0) => {
    field.clearDraft();
    setCursor((current) => U.shiftIsoDate(current, days, months));
  };

  const toggle = () => {
    if (open) setOpen(false);
    else openPanel();
    textRef.current?.focus();
  };

  const handleChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    field.change(event.target.value);
    const typed = U.parseDateText(event.target.value, locale);
    if (typed) setCursor(typed);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || !interactive) return;

    if (!open) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        openPanel();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        field.flush();
      }
      return;
    }

    // Space is a plain character while the text is being typed.
    if (event.key === ' ' && field.draft !== null) return;
    switch (event.key) {
      case 'ArrowLeft':
        move(-1);
        break;
      case 'ArrowRight':
        move(1);
        break;
      case 'ArrowUp':
        move(-7);
        break;
      case 'ArrowDown':
        move(7);
        break;
      case 'PageUp':
        move(0, -1);
        break;
      case 'PageDown':
        move(0, 1);
        break;
      case 'Enter':
      case ' ':
        if (field.draft !== null) {
          if (field.flush()) setOpen(false);
        } else {
          pick(cursor);
        }
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const handleBlur = (event: React.FocusEvent<HTMLInputElement>) => {
    field.flush();
    setOpen(false);
    onBlur?.(event);
  };

  const handleClick = (event: React.MouseEvent<HTMLInputElement>) => {
    onClick?.(event);
    if (!open) openPanel();
  };

  const setTextRef = (node: HTMLInputElement | null) => {
    textRef.current = node;
    inputRef?.(node);
  };

  return (
    <div ref={anchorRef} className={cn('min-w-0', wrapperClassName)}>
      <Input
        {...restInput}
        ref={setTextRef}
        id={id}
        autoFocus={autoFocus}
        value={field.shown}
        placeholder={placeholder ?? U.dateLocaleFormat(locale).placeholder}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        controlSize={controlSize}
        invalid={invalid || field.error}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        className={className}
        onChange={handleChange}
        onBlur={handleBlur}
        onKeyDown={handleKeyDown}
        onClick={handleClick}
        rightSlot={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={tr('Mở lịch')}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={!interactive}
            onMouseDown={keepFocus}
            onClick={toggle}
          >
            <CalendarGlyph />
          </Button>
        }
      />
      <Popover
        open={open && interactive}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        placement="bottom-start"
        role="dialog"
        aria-label={tr('Chọn ngày')}
        onMouseDown={keepFocus}
      >
        <CalendarPanel
          cursor={cursor}
          selected={value}
          min={min}
          max={max}
          locale={locale}
          allowClear={!required}
          onPick={pick}
          onNavigate={(months) => setCursor((current) => U.shiftIsoDate(current, 0, months))}
          onClear={clear}
        />
      </Popover>
    </div>
  );
}

// ─── Time field (text + clock) ────────────────────────────────────────────────
interface TimeFieldProps {
  id?: string;
  value: string;
  placeholder?: string;
  controlSize: ControlSize;
  invalid: boolean;
  disabled: boolean;
  readOnly: boolean;
  required: boolean;
  autoFocus?: boolean;
  className?: string;
  wrapperClassName?: string;
  inputProps: React.InputHTMLAttributes<HTMLInputElement>;
  inputRef?: (node: HTMLInputElement | null) => void;
  check: (time: string) => boolean;
  onCommit: (time: string) => void;
}

function TimeField({
  id,
  value,
  placeholder,
  controlSize,
  invalid,
  disabled,
  readOnly,
  required,
  autoFocus,
  className,
  wrapperClassName,
  inputProps,
  inputRef,
  check,
  onCommit,
}: TimeFieldProps) {
  const { onBlur, onKeyDown, ...restInput } = inputProps;
  const field = useTextDraft(
    value,
    U.parseTimeText,
    (time) => time,
    check,
    onCommit,
  );

  return (
    <Input
      {...restInput}
      ref={inputRef}
      id={id}
      autoFocus={autoFocus}
      value={field.shown}
      placeholder={placeholder ?? 'hh:mm'}
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      controlSize={controlSize}
      invalid={invalid || field.error}
      disabled={disabled}
      readOnly={readOnly}
      required={required}
      className={className}
      wrapperClassName={wrapperClassName}
      leftIcon={<ClockGlyph />}
      onChange={(event) => field.change(event.target.value)}
      onBlur={(event) => {
        field.flush();
        onBlur?.(event);
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.key === 'Enter' && !event.defaultPrevented && !readOnly && !disabled) {
          event.preventDefault();
          field.flush();
        }
      }}
    />
  );
}

// ─── Month field (trigger + grid) ─────────────────────────────────────────────
interface MonthFieldProps {
  id?: string;
  value: string;
  min?: string;
  max?: string;
  locale: string;
  placeholder?: string;
  controlSize: ControlSize;
  invalid: boolean;
  disabled: boolean;
  readOnly: boolean;
  autoFocus?: boolean;
  className?: string;
  wrapperClassName?: string;
  buttonProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  buttonRef?: (node: HTMLButtonElement | null) => void;
  onCommit: (month: string) => void;
}

function MonthField({
  id,
  value,
  min,
  max,
  locale,
  placeholder,
  controlSize,
  invalid,
  disabled,
  readOnly,
  autoFocus,
  className,
  wrapperClassName,
  buttonProps,
  buttonRef,
  onCommit,
}: MonthFieldProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(() => U.parseMonthIso(value)?.year ?? new Date().getFullYear());
  const interactive = !disabled && !readOnly;
  const selected = U.parseMonthIso(value);
  const today = new Date();
  const minMonth = min?.slice(0, 7);
  const maxMonth = max?.slice(0, 7);
  const label = U.formatMonthIso(value, locale);

  const toggle = () => {
    if (!interactive) return;
    if (open) {
      setOpen(false);
      return;
    }
    setViewYear(U.parseMonthIso(value)?.year ?? new Date().getFullYear());
    setOpen(true);
  };

  const pickMonth = (ym: string) => {
    setOpen(false);
    onCommit(ym);
  };

  return (
    <div ref={anchorRef} className={cn('min-w-0', wrapperClassName)}>
      <button
        type="button"
        {...buttonProps}
        ref={buttonRef}
        id={id}
        autoFocus={autoFocus}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        onClick={toggle}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && interactive && !open) {
            event.preventDefault();
            toggle();
          }
        }}
        className={cn(
          CONTROL_CLASSES,
          CONTROL_HEIGHT[controlSize],
          'flex items-center gap-2 text-left',
          invalid && INVALID_CLASSES,
          className,
        )}
      >
        <span className="shrink-0 text-muted-foreground">
          <CalendarGlyph />
        </span>
        <span className={cn('min-w-0 flex-1 truncate', !label && 'text-subtle-foreground')}>
          {label || placeholder || tr('Chọn tháng')}
        </span>
        <span className="shrink-0 text-muted-foreground">
          <ChevronDownGlyph />
        </span>
      </button>
      <Popover
        open={open && interactive}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        placement="bottom-start"
        role="dialog"
        aria-label={tr('Chọn tháng')}
      >
        <div className="w-[18.5rem] p-1">
          <div className="flex items-center justify-between pb-2">
            <Button variant="ghost" size="icon-sm" aria-label={tr('Năm trước')} onClick={() => setViewYear((year) => year - 1)}>
              <ChevronLeftGlyph />
            </Button>
            <span className="text-sm font-semibold text-foreground">{viewYear}</span>
            <Button variant="ghost" size="icon-sm" aria-label={tr('Năm sau')} onClick={() => setViewYear((year) => year + 1)}>
              <ChevronRightGlyph />
            </Button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {Array.from({ length: 12 }, (_, index) => {
              const month = index + 1;
              const ym = U.monthIso(viewYear, month);
              const isSelected = selected?.year === viewYear && selected.month === month;
              const isCurrent = today.getFullYear() === viewYear && today.getMonth() + 1 === month;
              return (
                <button
                  key={month}
                  type="button"
                  tabIndex={-1}
                  disabled={!U.inRange(ym, minMonth, maxMonth)}
                  aria-label={U.formatMonthIso(ym, locale)}
                  aria-pressed={isSelected}
                  onClick={() => pickMonth(ym)}
                  className={cn(
                    'h-9 rounded-lg text-sm transition-[background-color,color] duration-150',
                    'disabled:cursor-not-allowed disabled:opacity-40',
                    isSelected ? 'bg-primary text-white hover:bg-primary-hover' : 'text-foreground hover:bg-muted',
                    isCurrent && !isSelected && 'text-primary ring-1 ring-inset ring-primary',
                  )}
                >
                  {U.formatMonthShort(month, locale)}
                </button>
              );
            })}
          </div>
        </div>
      </Popover>
    </div>
  );
}

// ─── DateInput ────────────────────────────────────────────────────────────────
/**
 * Date, time, date + time and month picker in the kit look. Same props and value formats as the
 * native `<input type="date" | "time" | "datetime-local" | "month">`, so call sites do not change.
 *
 * - `date`: type the date (dd/mm/yyyy in vi) or open the calendar (click, the icon or ↓).
 * - `time`: type `8`, `830`, `8:30` or `8h30`; it is tidied to `HH:mm` on blur.
 * - `datetime-local`: a date field and a time field on one row.
 * - `month`: a button that opens a year and month grid.
 *
 * Keys in the calendar: arrows move a day (←→) or a week (↑↓), PageUp / PageDown a month,
 * Enter or Space picks, Esc closes. A value outside `min` / `max` is locked, and typed text that
 * does not parse keeps the old value and shows the error.
 *
 * The ref goes to the text input (the date field for `datetime-local`); for `month` it is the trigger button.
 */
export const DateInput = React.forwardRef<HTMLInputElement, DateInputProps>(function DateInput(props, forwardedRef) {
  const {
    type = 'date',
    value,
    defaultValue,
    onChange,
    onValueChange,
    min,
    max,
    name,
    id,
    required = false,
    disabled = false,
    readOnly = false,
    controlSize = 'md',
    invalid = false,
    className,
    wrapperClassName,
    placeholder,
    autoFocus,
    ...rest
  } = props;

  const locale = appLocale();
  const isControlled = value !== undefined;
  const [innerValue, setInnerValue] = useState(() => String(defaultValue ?? ''));
  const raw = isControlled ? String(value ?? '') : innerValue;
  // min / max come from plain input props (number or string); the picker works on strings.
  const minText = min == null ? undefined : String(min);
  const maxText = max == null ? undefined : String(max);
  const isDateTime = type === 'datetime-local';
  const split = U.splitDateTime(raw);
  const datePart = isDateTime ? split.date : raw;
  const rawTime = isDateTime ? split.time : '';

  // The time part is kept while the date is empty, so a time typed first is not lost.
  const [localTime, setLocalTime] = useState(rawTime);
  useEffect(() => {
    if (rawTime) setLocalTime(rawTime);
  }, [rawTime]);

  const emit = (next: string) => {
    if (next === raw) return;
    if (!isControlled) setInnerValue(next);
    const target = { value: next, name, id, type } as unknown as HTMLInputElement;
    onChange?.({ target, currentTarget: target, type: 'change' } as unknown as React.ChangeEvent<HTMLInputElement>);
    onValueChange?.(next);
  };

  const commitDate = (iso: string) => {
    emit(iso && isDateTime ? U.joinDateTime(iso, localTime) : iso);
  };

  const commitTime = (time: string) => {
    if (!isDateTime) {
      emit(time);
      return;
    }
    const next = time || '00:00';
    setLocalTime(next);
    if (datePart) emit(U.joinDateTime(datePart, next));
  };

  // Ranges: a datetime checks its date part against the day bounds and the whole value on time.
  const dateMin = isDateTime ? minText?.slice(0, 10) : minText;
  const dateMax = isDateTime ? maxText?.slice(0, 10) : maxText;
  const checkTime = (time: string) => {
    if (!isDateTime) return U.inRange(time, minText, maxText);
    return !datePart || U.inRange(U.joinDateTime(datePart, time), minText, maxText);
  };

  const setRef = (node: HTMLInputElement | null) => assignRef(forwardedRef, node);
  const hidden = name != null ? <input type="hidden" name={name} value={raw} /> : null;

  if (type === 'month') {
    return (
      <>
        <MonthField
          id={id}
          value={raw}
          min={minText}
          max={maxText}
          locale={locale}
          placeholder={placeholder}
          controlSize={controlSize}
          invalid={invalid}
          disabled={disabled}
          readOnly={readOnly}
          autoFocus={autoFocus}
          className={className}
          wrapperClassName={wrapperClassName}
          buttonProps={rest as React.ButtonHTMLAttributes<HTMLButtonElement>}
          buttonRef={(node) => setRef(node as unknown as HTMLInputElement | null)}
          onCommit={emit}
        />
        {hidden}
      </>
    );
  }

  if (type === 'time') {
    return (
      <>
        <TimeField
          id={id}
          value={raw}
          placeholder={placeholder}
          controlSize={controlSize}
          invalid={invalid}
          disabled={disabled}
          readOnly={readOnly}
          required={required}
          autoFocus={autoFocus}
          className={className}
          wrapperClassName={wrapperClassName}
          inputProps={rest}
          inputRef={setRef}
          check={checkTime}
          onCommit={commitTime}
        />
        {hidden}
      </>
    );
  }

  if (!isDateTime) {
    return (
      <>
        <DateField
          id={id}
          value={datePart}
          min={dateMin}
          max={dateMax}
          locale={locale}
          placeholder={placeholder}
          controlSize={controlSize}
          invalid={invalid}
          disabled={disabled}
          readOnly={readOnly}
          required={required}
          autoFocus={autoFocus}
          className={className}
          wrapperClassName={wrapperClassName}
          inputProps={rest}
          inputRef={setRef}
          onCommit={commitDate}
        />
        {hidden}
      </>
    );
  }

  return (
    <>
      <div className={cn('flex min-w-0 items-center gap-2', wrapperClassName)}>
        <DateField
          id={id}
          value={datePart}
          min={dateMin}
          max={dateMax}
          locale={locale}
          placeholder={placeholder}
          controlSize={controlSize}
          invalid={invalid}
          disabled={disabled}
          readOnly={readOnly}
          required={required}
          autoFocus={autoFocus}
          className={className}
          wrapperClassName="min-w-0 flex-1"
          inputProps={rest}
          inputRef={setRef}
          onCommit={commitDate}
        />
        <TimeField
          value={localTime}
          controlSize={controlSize}
          invalid={invalid}
          disabled={disabled}
          readOnly={readOnly}
          required={required}
          className={className}
          wrapperClassName="w-[6.5rem] shrink-0"
          inputProps={{}}
          check={checkTime}
          onCommit={commitTime}
        />
      </div>
      {hidden}
    </>
  );
});
DateInput.displayName = 'DateInput';
