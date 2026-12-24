import React, { createContext, useId } from 'react';
import { cn } from '@/lib/cn';

export interface LabelProps extends React.LabelHTMLAttributes<HTMLLabelElement> {
  /** Appends a `text-destructive` asterisk after the text. */
  required?: boolean;
}

/** Form label: `text-sm font-medium text-foreground`. */
export const Label = React.forwardRef<HTMLLabelElement, LabelProps>(
  ({ className, required = false, children, ...props }, ref) => (
    <label ref={ref} className={cn('text-sm font-medium text-foreground', className)} {...props}>
      {children}
      {required && (
        <span className="ml-0.5 text-destructive" aria-hidden="true">
          *
        </span>
      )}
    </label>
  ),
);
Label.displayName = 'Label';

/**
 * State that `FormField` shares with the controls inside it. `Input` and `Textarea`
 * read it to set `aria-invalid` and `aria-describedby` without any extra prop.
 */
export interface FormFieldContextValue {
  /** True while the field shows an error. */
  invalid: boolean;
  /** `id` of the hint or error line, when one is shown. */
  describedById?: string;
}

export const FormFieldContext = createContext<FormFieldContextValue | null>(null);

export interface FormFieldProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  /** Label text rendered above the control. */
  label: React.ReactNode;
  /** Helper text under the control (hidden while `error` is set). */
  hint?: React.ReactNode;
  /** Error message under the control (`text-destructive`); replaces `hint` when present. */
  error?: React.ReactNode;
  /** Marks the label with a required asterisk. */
  required?: boolean;
  /** `id` of the control, wired to the label's `htmlFor`. */
  htmlFor?: string;
  /** The control (Input, Select, Textarea, ...). */
  children: React.ReactNode;
}

/**
 * Vertical stack: label (gap 0.5rem), control, then the error or the hint (text-13).
 * Pass `htmlFor` matching the control's `id` so the label focuses it.
 */
export const FormField = React.forwardRef<HTMLDivElement, FormFieldProps>(
  ({ label, hint, error, required = false, htmlFor, className, children, ...props }, ref) => {
    const messageId = useId();
    // Callers pass '' when there is no message: an empty string is neither an error (red border, alert) nor a hint line.
    const hasError = error != null && error !== false && error !== '';
    const hasHint = !hasError && hint != null && hint !== false && hint !== '';

    return (
      <div ref={ref} className={cn('flex flex-col gap-2', className)} {...props}>
        {label != null && (
          <Label htmlFor={htmlFor} required={required}>
            {label}
          </Label>
        )}
        <FormFieldContext.Provider
          value={{ invalid: hasError, describedById: hasError || hasHint ? messageId : undefined }}
        >
          {children}
        </FormFieldContext.Provider>
        {hasError ? (
          <p id={messageId} className="text-13 text-destructive" role="alert">
            {error}
          </p>
        ) : hasHint ? (
          <p id={messageId} className="text-13 text-muted-foreground">
            {hint}
          </p>
        ) : null}
      </div>
    );
  },
);
FormField.displayName = 'FormField';
