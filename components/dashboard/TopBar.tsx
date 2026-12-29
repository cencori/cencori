'use client';

import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** What a link or button in a TopBar looks like. */
export const TOP_BAR_ACTION = 'shrink-0 font-medium text-foreground underline underline-offset-2';

/** One full-width bar above the whole console. Its place is made by useTopBar. */
export function TopBar({ tone, icon: Icon, title, detail, role = 'status', className, children }: {
    tone: 'amber' | 'red';
    icon: LucideIcon;
    title: string;
    detail?: ReactNode;
    role?: 'status' | 'alert';
    className?: string;
    children?: ReactNode;
}) {
    return (
        <div
            role={role}
            className={cn(
                'fixed inset-x-0 top-0 z-[60] flex h-12 items-center justify-center gap-2.5 border-b px-10 text-xs',
                tone === 'red'
                    ? 'border-red-500/20 bg-red-50 dark:bg-[#2a0e0e]'
                    : 'border-amber-500/20 bg-amber-50 dark:bg-[#2b1c06]',
                className,
            )}
        >
            <span
                className={cn(
                    'flex size-4 shrink-0 items-center justify-center rounded-[4px] text-black',
                    tone === 'red' ? 'bg-red-500' : 'bg-amber-500',
                )}
            >
                <Icon className="size-2.5" strokeWidth={2.75} />
            </span>
            <span className="min-w-0 truncate">
                <span className="font-medium text-foreground">{title}</span>
                {detail && <span className="text-muted-foreground"> · {detail}</span>}
            </span>
            {children}
        </div>
    );
}
