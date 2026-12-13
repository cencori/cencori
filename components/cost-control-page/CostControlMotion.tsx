"use client";

import React from "react";
import { Alert02Icon, CancelCircleIcon, CheckmarkCircle02Icon, PauseCircleIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "@/lib/utils";
import styles from "./CostControlPage.module.css";

/*
 * The moving parts of /cost-control:
 *   HeroPills   spend events drifting in and out around the headline
 *   BlurWords   a statement that sharpens word by word as it scrolls in
 *   Walkthrough the five levels, with a pinned panel that follows the step in view
 *   Reveal      fade and rise into view once
 * All of them sit still under prefers-reduced-motion.
 */

/* ------------------------------------------------------------------ */

type Tone = "ok" | "warn" | "stop" | "pause";

/** Place with left or right, and top, as percentages of the hero. */
export type Pill = { label: string; amount: string; note?: string; tone: Tone; left?: string; right?: string; top: string; delay: number; duration: number };

const TONE_ICON: Record<Tone, { icon: typeof CheckmarkCircle02Icon; className: string }> = {
    ok: { icon: CheckmarkCircle02Icon, className: "text-emerald-500" },
    warn: { icon: Alert02Icon, className: "text-amber-500" },
    stop: { icon: CancelCircleIcon, className: "text-red-500" },
    pause: { icon: PauseCircleIcon, className: "text-neutral-700" },
};

const TONE_NOTE: Record<Tone, string> = {
    ok: "text-black/40",
    warn: "text-amber-600",
    stop: "text-red-600",
    pause: "text-black/60",
};

export function HeroPills({ pills }: { pills: Pill[] }) {
    return (
        <div aria-hidden className="pointer-events-none absolute inset-0 hidden xl:block">
            {pills.map((pill) => (
                <div
                    key={pill.label}
                    className={cn(styles.pill, "absolute flex items-center gap-2 rounded-full border border-black/[0.07] bg-white py-1.5 pr-3 pl-2 text-[12px] whitespace-nowrap shadow-[0_1px_2px_rgba(0,0,0,0.04),0_6px_16px_-8px_rgba(0,0,0,0.12)]")}
                    style={{ left: pill.left, right: pill.right, top: pill.top, animationDelay: `${pill.delay}s`, animationDuration: `${pill.duration}s` }}
                >
                    <HugeiconsIcon className={cn("shrink-0", TONE_ICON[pill.tone].className)} color="currentColor" icon={TONE_ICON[pill.tone].icon} size={15} strokeWidth={1.8} />
                    <span className="text-black/75">{pill.label}</span>
                    <span className="h-3 w-px bg-black/10" />
                    <span className="font-medium tabular-nums text-black/85">{pill.amount}</span>
                    {pill.note ? <span className={cn("text-[11px]", TONE_NOTE[pill.tone])}>{pill.note}</span> : null}
                </div>
            ))}
        </div>
    );
}

/* ------------------------------------------------------------------ */

function useReducedMotion() {
    const [reduced, setReduced] = React.useState(false);
    React.useEffect(() => {
        const query = window.matchMedia("(prefers-reduced-motion: reduce)");
        setReduced(query.matches);
        const onChange = () => setReduced(query.matches);
        query.addEventListener("change", onChange);
        return () => query.removeEventListener("change", onChange);
    }, []);
    return reduced;
}

/** Each word goes from blurred and faint to sharp as the block scrolls up the screen. */
export function BlurWords({ text, className }: { text: string; className?: string }) {
    const ref = React.useRef<HTMLParagraphElement>(null);
    const reduced = useReducedMotion();
    const words = text.split(" ");

    React.useEffect(() => {
        const node = ref.current;
        if (!node) return;
        const spans = Array.from(node.querySelectorAll<HTMLSpanElement>("[data-word]"));
        if (reduced) {
            spans.forEach((span) => { span.style.opacity = "1"; span.style.filter = "none"; });
            return;
        }
        let frame = 0;
        const update = () => {
            frame = 0;
            const rect = node.getBoundingClientRect();
            const viewport = window.innerHeight;
            // 0 when the top reaches 85% down the screen, 1 when the bottom reaches 45%.
            const start = viewport * 0.85;
            const end = viewport * 0.45 - rect.height;
            const progress = Math.min(1, Math.max(0, (start - rect.top) / (start - end)));
            const lit = progress * spans.length;
            spans.forEach((span, index) => {
                const amount = Math.min(1, Math.max(0, lit - index));
                span.style.opacity = String(0.18 + amount * 0.82);
                span.style.filter = amount >= 1 ? "none" : `blur(${(1 - amount) * 6}px)`;
            });
        };
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
        update();
        window.addEventListener("scroll", onScroll, { passive: true });
        window.addEventListener("resize", onScroll);
        return () => {
            window.removeEventListener("scroll", onScroll);
            window.removeEventListener("resize", onScroll);
            if (frame) cancelAnimationFrame(frame);
        };
    }, [reduced]);

    return (
        <p ref={ref} className={className}>
            {words.map((word, index) => (
                <React.Fragment key={index}>
                    <span data-word className="inline-block transition-[filter] duration-150" style={{ opacity: 0.18, filter: "blur(6px)" }}>
                        {word}
                    </span>
                    {index < words.length - 1 ? " " : null}
                </React.Fragment>
            ))}
        </p>
    );
}

/* ------------------------------------------------------------------ */

export function Reveal({ children, className, delay = 0 }: { children: React.ReactNode; className?: string; delay?: number }) {
    const ref = React.useRef<HTMLDivElement>(null);
    const [shown, setShown] = React.useState(false);
    React.useEffect(() => {
        const node = ref.current;
        if (!node) return;
        const observer = new IntersectionObserver(([entry]) => {
            if (entry?.isIntersecting) { setShown(true); observer.disconnect(); }
        }, { rootMargin: "0px 0px -12% 0px" });
        observer.observe(node);
        return () => observer.disconnect();
    }, []);
    return (
        <div
            ref={ref}
            className={cn(styles.reveal, shown && styles.revealShown, className)}
            style={{ transitionDelay: shown ? `${delay}ms` : undefined }}
        >
            {children}
        </div>
    );
}

/* ------------------------------------------------------------------ */

export type WalkthroughStep = { id: string; number: string; content: React.ReactNode; panel: React.ReactNode; tint: string };

/**
 * Steps scroll on the left; on large screens the panel on the right stays put,
 * crossfades to the step in view and takes its tint. On small screens each
 * step shows its own panel underneath.
 */
export function Walkthrough({ steps }: { steps: WalkthroughStep[] }) {
    const [active, setActive] = React.useState(0);
    const refs = React.useRef<(HTMLDivElement | null)[]>([]);

    React.useEffect(() => {
        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const index = refs.current.indexOf(entry.target as HTMLDivElement);
                    if (index >= 0) setActive(index);
                }
            },
            { rootMargin: "-45% 0px -45% 0px" },
        );
        refs.current.forEach((node) => node && observer.observe(node));
        return () => observer.disconnect();
    }, []);

    return (
        <div className="grid gap-x-16 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
            <div>
                {steps.map((step, index) => (
                    <div
                        key={step.id}
                        id={step.id}
                        ref={(node) => { refs.current[index] = node; }}
                        className={cn(
                            "scroll-mt-28 py-14 transition-opacity duration-500 lg:flex lg:min-h-[78vh] lg:flex-col lg:justify-center lg:py-0",
                            index === active ? "lg:opacity-100" : "lg:opacity-25",
                        )}
                    >
                        <p className="text-[88px] leading-none font-light tracking-[-0.05em] text-black/15 tabular-nums sm:text-[104px]">{step.number}</p>
                        {step.content}
                        <div className="mt-10 overflow-hidden rounded-2xl lg:hidden" style={{ backgroundColor: step.tint }}>
                            <div className="flex min-h-[420px] items-center justify-center p-5 sm:p-10">{step.panel}</div>
                        </div>
                    </div>
                ))}
            </div>

            <div className="hidden lg:block">
                <div className="sticky top-[calc(50vh-290px)]">
                    <div
                        className="relative h-[580px] overflow-hidden rounded-2xl transition-[background-color] duration-700"
                        style={{ backgroundColor: steps[active]?.tint }}
                    >
                        {steps.map((step, index) => (
                            <div
                                key={step.id}
                                aria-hidden={index !== active}
                                className={cn(
                                    "absolute inset-0 flex items-center justify-center p-12 transition-[opacity,transform,filter] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
                                    index === active ? "scale-100 opacity-100 blur-0" : "pointer-events-none scale-[0.98] opacity-0 blur-[2px]",
                                )}
                            >
                                {/* Remounts on arrival so the panel's bars fill again. */}
                                <div key={index === active ? "on" : "off"} className="w-full">{step.panel}</div>
                            </div>
                        ))}
                        <div className="absolute inset-x-0 bottom-5 flex justify-center gap-1.5">
                            {steps.map((step, index) => (
                                <a
                                    key={step.id}
                                    href={`#${step.id}`}
                                    aria-label={`Go to ${step.id}`}
                                    className={cn("h-[3px] w-5 rounded-full transition-colors duration-300", index === active ? "bg-black/70" : "bg-black/15 hover:bg-black/30")}
                                />
                            ))}
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
