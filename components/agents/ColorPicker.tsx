"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/** A few colours that work well as a chat's accent, one click away. */
const PRESETS = ["#111111", "#4069e2", "#2563eb", "#0ea5e9", "#14b8a6", "#16a34a", "#ca8a04", "#ea580c", "#dc2626", "#db2777", "#9333ea", "#64748b"];

type Hsv = { h: number; s: number; v: number };

const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

function hexToHsv(hex: string): Hsv {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    let h = 0;
    if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
    const f = (n: number) => {
        const k = (n + h / 60) % 6;
        return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, "0");
    };
    return `#${f(5)}${f(3)}${f(1)}`;
}

/** Drag on an element: reports the pointer's position inside it as 0–1 on each axis. */
function useDrag(onMove: (x: number, y: number) => void) {
    const ref = useRef<HTMLDivElement>(null);
    const move = useRef(onMove);
    move.current = onMove;
    const report = (event: PointerEvent | React.PointerEvent) => {
        const box = ref.current?.getBoundingClientRect();
        if (!box) return;
        move.current(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)));
    };
    const onPointerDown = (event: React.PointerEvent) => {
        event.preventDefault();
        report(event);
        const up = () => { window.removeEventListener("pointermove", report); window.removeEventListener("pointerup", up); };
        window.addEventListener("pointermove", report);
        window.addEventListener("pointerup", up);
    };
    return { ref, onPointerDown };
}

/**
 * The console's colour picker: a swatch that opens presets, a colour area, a
 * hue slider and the hex value. Replaces the browser's own picker.
 */
export function ColorPicker({ value, onChange, disabled, label = "Colour" }: { value: string; onChange: (hex: string) => void; disabled?: boolean; label?: string }) {
    const safe = isHex(value) ? value.toLowerCase() : "#111111";
    // Kept here so hue survives greys and black (where the hex alone loses it).
    const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(safe));
    const [text, setText] = useState(safe);
    useEffect(() => {
        if (hsvToHex(hsv) !== safe) setHsv(hexToHsv(safe));
        setText(safe);
    }, [safe]); // eslint-disable-line react-hooks/exhaustive-deps

    const set = (next: Hsv) => {
        setHsv(next);
        const hex = hsvToHex(next);
        setText(hex);
        onChange(hex);
    };
    const area = useDrag((x, y) => set({ ...hsv, s: x, v: 1 - y }));
    const hue = useDrag((x) => set({ ...hsv, h: Math.min(359.9, x * 360) }));
    const commitText = (raw: string) => {
        const hex = (raw.startsWith("#") ? raw : `#${raw}`).toLowerCase();
        if (isHex(hex)) { setHsv(hexToHsv(hex)); onChange(hex); } else setText(safe);
    };

    return (
        <Popover>
            <PopoverTrigger asChild>
                <button type="button" disabled={disabled} aria-label={label} className="flex h-7 items-center gap-2 rounded-md bg-border/30 pl-1 pr-2.5 text-xs transition-colors hover:bg-border/50 disabled:cursor-not-allowed disabled:opacity-60">
                    <span className="h-5 w-5 rounded ring-1 ring-inset ring-black/10 dark:ring-white/15" style={{ background: safe }} />
                    <span className="font-mono">{safe}</span>
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-60 space-y-3 p-3">
                <div className="grid grid-cols-6 gap-1.5">
                    {PRESETS.map((preset) => (
                        <button key={preset} type="button" aria-label={preset} onClick={() => { setHsv(hexToHsv(preset)); setText(preset); onChange(preset); }} className="flex aspect-square items-center justify-center rounded-md ring-1 ring-inset ring-black/10 transition-transform hover:scale-105 dark:ring-white/15" style={{ background: preset }}>
                            {preset === safe && <Check className="h-3.5 w-3.5 text-white mix-blend-difference" />}
                        </button>
                    ))}
                </div>

                <div
                    {...area}
                    className="relative h-32 cursor-crosshair touch-none overflow-hidden rounded-md"
                    style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv.h} 100% 50%))` }}
                >
                    <span className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.3)]" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: safe }} />
                </div>

                <div
                    {...hue}
                    className="relative h-2.5 cursor-pointer touch-none rounded-full"
                    style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
                >
                    <span className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.3)]" style={{ left: `${(hsv.h / 360) * 100}%`, background: `hsl(${hsv.h} 100% 50%)` }} />
                </div>

                <div className="flex items-center gap-2">
                    <span className="h-7 w-7 shrink-0 rounded-md ring-1 ring-inset ring-black/10 dark:ring-white/15" style={{ background: safe }} />
                    <input
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        onBlur={(event) => commitText(event.target.value.trim())}
                        onKeyDown={(event) => { if (event.key === "Enter") commitText((event.target as HTMLInputElement).value.trim()); }}
                        maxLength={7}
                        spellCheck={false}
                        aria-label="Hex colour"
                        className={cn("h-7 w-full rounded-md bg-border/30 px-2 font-mono text-xs outline-none transition-colors focus:bg-border/50")}
                    />
                </div>
            </PopoverContent>
        </Popover>
    );
}
