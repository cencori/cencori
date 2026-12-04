import React from "react";

import { cn } from "@/lib/utils";

/**
 * Line-drawn technical marks for the docs home's cards, drawn like a
 * blueprint: hairline strokes, dashed construction lines, small nodes and
 * ticks. They set a tone more than they label the card.
 */
const GLYPHS = {
  /** A small graph: four nodes, one lit, joined through a hub. */
  graph: (
    <>
      <path d="M14.1 14.1 20.8 20.8M33.9 14.1 27.2 20.8M20.8 27.2 14.1 33.9M27.2 27.2 33.9 33.9" />
      <path d="M15 12h18M15 36h18" strokeDasharray="1.5 2.5" />
      <circle cx="12" cy="12" r="3" />
      <circle cx="36" cy="12" r="3" />
      <circle cx="12" cy="36" r="3" />
      <circle cx="36" cy="36" r="3" fill="currentColor" />
      <circle cx="24" cy="24" r="4.5" />
      <circle cx="24" cy="24" r="1.2" fill="currentColor" />
    </>
  ),
  /** A wireframe cube with its hidden edges dashed. */
  cube: (
    <>
      <path d="M24 6 40 15v18L24 42 8 33V15Z" />
      <path d="M8 15l16 9 16-9M24 24v18" />
      <path d="M24 6v18M8 33l16-9 16 9" strokeDasharray="1.5 2.5" opacity="0.6" />
      <circle cx="24" cy="24" r="1.5" fill="currentColor" />
    </>
  ),
  /** Rings with a crosshair and measuring ticks. */
  target: (
    <>
      <circle cx="24" cy="24" r="16" />
      <circle cx="24" cy="24" r="9" strokeDasharray="1.5 2.5" />
      <path d="M24 2v8M24 38v8M2 24h8M38 24h8" />
      <path d="M24 21v6M21 24h6" />
      <path d="M35.3 12.7l1.4-1.4M12.7 35.3l-1.4 1.4M12.7 12.7l-1.4-1.4M35.3 35.3l1.4 1.4" opacity="0.6" />
    </>
  ),
  /** A trace in a scope frame. */
  wave: (
    <>
      <path d="M6 12V8h4M42 12V8h-4M6 36v4h4M42 36v4h-4" />
      <path d="M6 24h36" strokeDasharray="1.5 2.5" opacity="0.6" />
      <path d="M8 24c3 0 3-10 6-10s3 20 6 20 3-14 6-14 3 8 6 8 3-4 6-4 2 0 2 0" />
      <circle cx="32" cy="28" r="1.5" fill="currentColor" />
    </>
  ),
  /** A dot matrix with a diagonal lit. */
  matrix: (
    <>
      {[0, 1, 2, 3, 4].flatMap((row) =>
        [0, 1, 2, 3, 4].map((col) => (
          <circle
            key={`${row}-${col}`}
            cx={8 + col * 8}
            cy={8 + row * 8}
            r={row === col || row + 1 === col ? 1.8 : 1}
            fill="currentColor"
            stroke="none"
            opacity={row === col || row + 1 === col ? 1 : 0.35}
          />
        )),
      )}
      <path d="M8 8l32 32" strokeDasharray="1.5 2.5" opacity="0.5" />
    </>
  ),
  /** An orbit around a core. */
  orbit: (
    <>
      <ellipse cx="24" cy="24" rx="19" ry="8" transform="rotate(-28 24 24)" />
      <ellipse cx="24" cy="24" rx="19" ry="8" transform="rotate(28 24 24)" strokeDasharray="1.5 2.5" opacity="0.6" />
      <circle cx="24" cy="24" r="4" />
      <circle cx="39.5" cy="15" r="2" fill="currentColor" />
    </>
  ),
  /** Three planes stacked in isometric. */
  layers: (
    <>
      <path d="M24 8 40 16 24 24 8 16Z" />
      <path d="M8 24l16 8 16-8" />
      <path d="M8 32l16 8 16-8" strokeDasharray="1.5 2.5" />
      <path d="M8 16v16M40 16v16" opacity="0.4" />
      <circle cx="24" cy="16" r="1.5" fill="currentColor" />
    </>
  ),
  /** A curve with its control handles. */
  bezier: (
    <>
      <path d="M8 38C14 10 34 38 40 10" />
      <path d="M8 38 16 14M40 10 32 34" strokeDasharray="1.5 2.5" opacity="0.6" />
      <rect x="6" y="36" width="4" height="4" />
      <rect x="38" y="8" width="4" height="4" />
      <circle cx="16" cy="14" r="2" fill="currentColor" />
      <circle cx="32" cy="34" r="2" fill="currentColor" />
    </>
  ),
  /** A hexagon split from its centre. */
  hex: (
    <>
      <path d="M24 5 40.5 14.5v19L24 43 7.5 33.5v-19Z" />
      <path d="M24 24V5M24 24l16.5 9.5M24 24 7.5 33.5" />
      <path d="M24 24l16.5-9.5M24 24v19M24 24 7.5 14.5" strokeDasharray="1.5 2.5" opacity="0.5" />
      <circle cx="24" cy="24" r="2" fill="currentColor" />
    </>
  ),
  /** Circuit traces between pads. */
  circuit: (
    <>
      <path d="M8 14h6l4 6M8 34h6l4-6M30 20h4l4-8h2M30 28h4l4 8h2" />
      <path d="M22 18v-6M26 18v-6M22 30v6M26 30v6" opacity="0.6" />
      <circle cx="6" cy="14" r="2" />
      <circle cx="6" cy="34" r="2" />
      <rect x="18" y="18" width="12" height="12" rx="1" />
      <circle cx="24" cy="24" r="1.5" fill="currentColor" />
      <circle cx="42" cy="12" r="2" fill="currentColor" />
      <circle cx="42" cy="36" r="2" fill="currentColor" />
    </>
  ),
  /** A radar sweep over range rings. */
  radar: (
    <>
      <path d="M8 40A32 32 0 0 1 40 8" />
      <path d="M8 40a22 22 0 0 1 22-22" strokeDasharray="1.5 2.5" />
      <path d="M8 40a12 12 0 0 1 12-12" />
      <path d="M8 40 34 14" />
      <path d="M8 40h34M8 40V6" opacity="0.4" />
      <circle cx="27" cy="21" r="2" fill="currentColor" />
    </>
  ),
  /** Brackets around a cursor: code. */
  brackets: (
    <>
      <path d="M16 10 6 24l10 14M32 10l10 14-10 14" />
      <path d="M27 14 21 34" />
      <path d="M4 44h40" strokeDasharray="1.5 2.5" opacity="0.5" />
      <circle cx="24" cy="44" r="1.5" fill="currentColor" />
    </>
  ),
};

export type GlyphName = keyof typeof GLYPHS;

export function TechGlyph({ name, className }: { name: GlyphName; className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("h-10 w-10", className)}
    >
      {GLYPHS[name]}
    </svg>
  );
}
