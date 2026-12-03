"use client";

import { Info } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The agent Settings page's pieces: a segmented choice, and the tiles, hints and modals below. */
export function Segmented<T extends string>({ value, options, onChange, disabled, className }: { value: T; options: Array<{ value: T; label: string }>; onChange: (value: T) => void; disabled?: boolean; className?: string }) {
    return (
        <div className={cn("inline-grid rounded-md bg-border/30 p-0.5 text-xs", className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
            {options.map((option) => (
                <button key={option.value} type="button" disabled={disabled} onClick={() => onChange(option.value)} className={cn("rounded px-3 py-1 transition-colors disabled:opacity-60", value === option.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
                    {option.label}
                </button>
            ))}
        </div>
    );
}

// ── The agent Settings page: groups of filled tiles, details on hover, bigger edits in a modal ──

/** Fields filled with the border colour, no outline (the same as Integrations). */
export const fieldClass = "h-9 w-full rounded-md bg-border/30 px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 hover:bg-border/40 focus:bg-border/50 disabled:cursor-not-allowed disabled:opacity-60";

/** The longer explanation, on hover of a small info icon. */
export function Hint({ children, label = "More about this" }: { children: React.ReactNode; label?: string }) {
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <button type="button" aria-label={label} className="inline-flex shrink-0 text-muted-foreground/60 transition-colors hover:text-foreground">
                    <Info className="h-3.5 w-3.5" />
                </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-64 text-left leading-5">{children}</TooltipContent>
        </Tooltip>
    );
}

/** A titled group of tiles. */
export function Group({ id, title, children }: { id?: string; title: string; children: React.ReactNode }) {
    return (
        <section id={id} className="scroll-mt-20">
            <h2 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{title}</h2>
            <div className="space-y-2">{children}</div>
        </section>
    );
}

/** One thing to manage: icon, name (with a hint), its state in a line, and its actions on the right. */
export function Tile({ icon, title, hint, status, children, footer, danger, className }: { icon?: React.ReactNode; title: string; hint?: React.ReactNode; status?: React.ReactNode; children?: React.ReactNode; footer?: React.ReactNode; danger?: boolean; className?: string }) {
    return (
        <div className={cn("rounded-lg", danger ? "bg-red-500/[0.06]" : "bg-border/30", className)}>
            <div className="flex items-center gap-3 px-4 py-3">
                {icon && <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-background/60 text-muted-foreground">{icon}</span>}
                <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-sm font-medium">
                        {title}
                        {hint && <Hint>{hint}</Hint>}
                    </p>
                    {status && <div className="mt-0.5 truncate text-xs text-muted-foreground">{status}</div>}
                </div>
                {children && <div className="flex shrink-0 items-center gap-2">{children}</div>}
            </div>
            {footer && <div className="border-t border-background/40 px-4 py-3">{footer}</div>}
        </div>
    );
}

/** A small label over a control, with an optional hint. */
export function FieldLabel({ label, hint, children, className }: { label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <label className={cn("block min-w-0", className)}>
            <span className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                {label}
                {hint && <Hint>{hint}</Hint>}
            </span>
            {children}
        </label>
    );
}

/** A modal's surface: raised a step above the page (the popover shade), with a faint edge instead of a bright border. */
export const modalSurface = "border-0 bg-popover shadow-2xl ring-1 ring-black/5 dark:ring-white/[0.06]";

/** A modal for an edit too big for the page. */
export function SettingsModal({ open, onOpenChange, title, description, children, footer, wide }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            {/* Nothing is focused on open: the first focusable thing is often an info icon, whose hint would pop up by itself. */}
            <DialogContent className={cn(modalSurface, "gap-5", wide ? "sm:max-w-xl" : "sm:max-w-md")} onOpenAutoFocus={(event) => event.preventDefault()}>
                <DialogHeader>
                    <DialogTitle className="text-base font-medium">{title}</DialogTitle>
                    {description && <DialogDescription className="text-xs leading-5">{description}</DialogDescription>}
                </DialogHeader>
                <div className="min-w-0 space-y-4">{children}</div>
                {footer && <div className="flex items-center justify-end gap-2">{footer}</div>}
            </DialogContent>
        </Dialog>
    );
}

/** A removable value (a website, a page, an email). */
export function Chip({ children, onRemove, disabled, mono }: { children: React.ReactNode; onRemove?: () => void; disabled?: boolean; mono?: boolean }) {
    return (
        <span className={cn("inline-flex items-center gap-1 rounded-md bg-border/40 px-2 py-1 text-[11px]", mono && "font-mono")}>
            {children}
            {onRemove && (
                <button type="button" disabled={disabled} onClick={onRemove} aria-label="Remove" className="text-muted-foreground hover:text-foreground">
                    <svg viewBox="0 0 12 12" className="h-3 w-3" aria-hidden><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
                </button>
            )}
        </span>
    );
}
