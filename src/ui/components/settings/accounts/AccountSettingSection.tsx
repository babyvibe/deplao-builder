/**
 * One setting of the open account (Settings → Accounts, right side), always open: icon + title, larger than everything
 * inside so it reads as the parent; one short description; a control that acts at once (switch, reload) on the right of
 * the title; the options right below it.
 */
import React, { useId } from 'react';
import { cn } from '@/lib/cn';

export function AccountSettingSection({ icon, title, description, action, className, children }: {
  icon: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Control on the right of the title: a switch that applies at once, a reload button… */
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={cn('flex gap-3', className)}>
      <span aria-hidden="true" className="flex h-6 w-5 flex-shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-[1_1_10rem]">
            <h4 id={titleId} className="text-15 font-semibold leading-6 text-foreground">{title}</h4>
            {description != null && <p className="mt-0.5 text-13 leading-relaxed text-muted-foreground">{description}</p>}
          </div>
          {action != null && <div className="flex flex-shrink-0 items-center gap-2">{action}</div>}
        </div>
        {children != null && <div className="mt-4">{children}</div>}
      </div>
    </section>
  );
}
