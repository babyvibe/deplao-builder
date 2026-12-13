import React from 'react';
import { cn } from '@/lib/cn';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

// No transition here: `press` (or `transition-colors` on links) carries it.
const BASE_CLASSES =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-transparent text-sm font-medium whitespace-nowrap ' +
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card ' +
  'disabled:cursor-not-allowed disabled:opacity-50 aria-[busy=true]:cursor-progress';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-white hover:bg-primary-hover',
  secondary: 'bg-accent text-foreground hover:bg-secondary-hover',
  outline: 'bg-field border-input text-foreground hover:bg-muted',
  ghost: 'bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
  // Tinted, never a solid red block: destructive actions read as a warning, not an alarm.
  destructive: 'bg-destructive/10 text-destructive hover:bg-destructive/20',
  // `h-auto p-0 border-0` intentionally overrides the size and border classes (cn() resolves the conflict).
  link: 'h-auto p-0 border-0 text-primary underline-offset-4 transition-colors hover:underline',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-9 px-4 text-13',
  md: 'h-10 px-5',
  lg: 'h-11 px-6 text-15',
  icon: 'h-10 w-10 p-0',
  'icon-sm': 'h-9 w-9 p-0',
};

/** Press feedback: the scale-down on `:active` plus the transition. Links and disabled buttons skip it. */
function pressClass(variant: ButtonVariant, size: ButtonSize): string {
  if (variant === 'link') return '';
  return size === 'icon' || size === 'icon-sm' ? 'press-sm' : 'press';
}

export interface ButtonVariantOptions {
  /** Visual style. Default `primary`. */
  variant?: ButtonVariant;
  /** Control height: `sm` 36px, `md` 40px, `lg` 44px, `icon` 40×40 square, `icon-sm` 36×36 square. Default `md`. */
  size?: ButtonSize;
  /** Extra classes merged last (can override anything). */
  className?: string;
}

/**
 * Returns the Button class string without rendering a `<button>`, so anchors or
 * router links can look like buttons: `<a className={buttonVariants({ variant: 'outline' })}>`.
 */
export function buttonVariants({ variant = 'primary', size = 'md', className }: ButtonVariantOptions = {}): string {
  return cn(BASE_CLASSES, SIZE_CLASSES[size], VARIANT_CLASSES[variant], pressClass(variant, size), className);
}

/** Inline spinner (uses `currentColor`, so it matches the button text colour of any variant). */
function Spinner({ className }: { className?: string }) {
  return (
    <svg
      className={cn('size-4 shrink-0 animate-[spin_650ms_linear_infinite]', className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4z" />
    </svg>
  );
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual style. Default `primary`. */
  variant?: ButtonVariant;
  /** Control height: `sm` 36px, `md` 40px, `lg` 44px, `icon` 40×40 square, `icon-sm` 36×36 square. Default `md`. */
  size?: ButtonSize;
  /**
   * Shows a spinner before the label and blocks clicks. The label stays visible and the
   * button keeps its colour (no fade). The spinner takes the place of `leftIcon`.
   */
  loading?: boolean;
  /** Icon rendered before the children (pass `className="h-4 w-4"` on the icon). */
  leftIcon?: React.ReactNode;
  /** Icon rendered after the children. */
  rightIcon?: React.ReactNode;
}

/**
 * Base button. `type` defaults to `"button"` so it never submits a form by accident.
 * For an icon-only button use `size="icon"` (or `"icon-sm"`) and pass an `aria-label`.
 */
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      variant = 'primary',
      size = 'md',
      loading = false,
      leftIcon,
      rightIcon,
      className,
      children,
      disabled,
      type = 'button',
      ...props
    },
    ref,
  ) => {
    const isDisabled = disabled || loading;

    return (
      <button
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        data-loading={loading || undefined}
        className={buttonVariants({
          variant,
          size,
          // A loading button is disabled for clicks, but it must not fade like a disabled one.
          className: cn(loading && 'disabled:opacity-100 disabled:active:scale-100', className),
        })}
        {...props}
      >
        {loading ? (
          <Spinner />
        ) : (
          leftIcon != null && (
            <span className="inline-flex shrink-0" aria-hidden="true">
              {leftIcon}
            </span>
          )
        )}
        {children != null && <span className="contents">{children}</span>}
        {rightIcon != null && (
          <span className="inline-flex shrink-0" aria-hidden="true">
            {rightIcon}
          </span>
        )}
      </button>
    );
  },
);
Button.displayName = 'Button';
