import { createElement } from "react";

/* Shared drawing kit for the /agents page: isometric projection, boxes,
   cylinders, gears, flat icons and the frame's corner crosshairs. */

export const INK = "#0a0a0a";
export const GREY = "#9a9a9a";
export const FAINT = "#c4c4c4";
export const DOTTED = "#7a7a7a";
export const SURFACE = "#fbfbfb";
export const COS30 = 0.8660254;

export type Vec = [number, number];

/** Isometric projection onto the 400×320 canvas, origin at (ox, oy). */
export function makeIso(oy: number, ox = 200) {
  const at = (x: number, y: number, z = 0): Vec => [
    ox + (x - y) * COS30,
    oy + (x + y) * 0.5 - z,
  ];
  const pt = (v: Vec) => `${v[0].toFixed(1)},${v[1].toFixed(1)}`;
  const poly = (vs: Vec[]) => `M${vs.map(pt).join("L")}Z`;
  const line = (a: Vec, b: Vec) => `M${pt(a)}L${pt(b)}`;
  const plane = (x: number, y: number, w: number, d: number, z = 0) =>
    poly([at(x, y, z), at(x + w, y, z), at(x + w, y + d, z), at(x, y + d, z)]);
  /** The three visible faces of a box standing on z0: top, left (+y side), right (+x side). */
  const box = (
    x: number,
    y: number,
    w: number,
    d: number,
    h: number,
    z0 = 0,
  ) => ({
    top: plane(x, y, w, d, z0 + h),
    left: poly([
      at(x, y + d, z0),
      at(x + w, y + d, z0),
      at(x + w, y + d, z0 + h),
      at(x, y + d, z0 + h),
    ]),
    right: poly([
      at(x + w, y, z0),
      at(x + w, y + d, z0),
      at(x + w, y + d, z0 + h),
      at(x + w, y, z0 + h),
    ]),
  });
  /** A vertical cylinder; an isometric circle of radius r is an ellipse 1.22r × 0.71r. */
  const cyl = (
    x: number,
    y: number,
    z: number,
    r: number,
    h: number,
    rings: number[] = [],
  ): Cyl => {
    const [cx, base] = at(x, y, z);
    return {
      cx,
      bottom: base,
      top: base - h,
      rx: r * 1.2247,
      ry: r * 0.7071,
      rings: rings.map((k) => base - k),
    };
  };
  /** SVG transform that maps flat (x, y) drawing coordinates onto the plane at height z. */
  const flat = (z: number) =>
    `matrix(${COS30} 0.5 ${-COS30} 0.5 ${ox} ${oy - z})`;
  return { at, line, plane, box, cyl, flat };
}

export type Faces = { top: string; left: string; right: string };
export type Cyl = {
  cx: number;
  bottom: number;
  top: number;
  rx: number;
  ry: number;
  rings: number[];
};

/** A solid colour for a box: light top, two darker sides. */
export type Tone = { top: string; left: string; right: string };

export function Box({ faces, stroke, tone }: { faces: Faces; stroke?: string; tone?: Tone }) {
  return (
    <g fill={SURFACE} stroke={stroke} strokeLinejoin="round" strokeWidth={1.2}>
      <path d={faces.left} fill={tone?.left} />
      <path d={faces.right} fill={tone?.right} />
      <path d={faces.top} fill={tone?.top} />
    </g>
  );
}

export function Cylinder({ c, stroke }: { c: Cyl; stroke?: string }) {
  const arc = (y: number) =>
    `M${c.cx - c.rx},${y}A${c.rx} ${c.ry} 0 0 0 ${c.cx + c.rx},${y}`;
  return (
    <g fill={SURFACE} stroke={stroke} strokeWidth={1.2}>
      <ellipse cx={c.cx} cy={c.bottom} rx={c.rx} ry={c.ry} />
      <rect
        fill={SURFACE}
        height={c.bottom - c.top}
        stroke="none"
        width={c.rx * 2}
        x={c.cx - c.rx}
        y={c.top}
      />
      <path
        d={`M${c.cx - c.rx},${c.top}V${c.bottom}M${c.cx + c.rx},${c.top}V${c.bottom}`}
        fill="none"
      />
      {c.rings.map((y) => (
        <path d={arc(y)} fill="none" key={y} />
      ))}
      <ellipse cx={c.cx} cy={c.top} rx={c.rx} ry={c.ry} />
    </g>
  );
}

export type IconData = readonly (readonly [string, Record<string, string | number>])[];

/** A Hugeicons icon drawn as raw SVG children, so it can sit inside an isometric transform. */
export function FlatIcon({ icon }: { icon: IconData }) {
  return (
    <>
      {icon.map(([tag, { key, ...attrs }], i) =>
        createElement(tag, { key: String(key ?? i), ...attrs, fill: "none" }),
      )}
    </>
  );
}

/** A rectangle path with its own radius per corner: [top-left, top-right, bottom-right, bottom-left]. */
export function roundRect(
  x: number,
  y: number,
  w: number,
  h: number,
  [tl, tr, br, bl]: [number, number, number, number],
) {
  return [
    `M${x + tl},${y}`,
    `H${x + w - tr}`,
    tr ? `A${tr} ${tr} 0 0 1 ${x + w},${y + tr}` : "",
    `V${y + h - br}`,
    br ? `A${br} ${br} 0 0 1 ${x + w - br},${y + h}` : "",
    `H${x + bl}`,
    bl ? `A${bl} ${bl} 0 0 1 ${x},${y + h - bl}` : "",
    `V${y + tl}`,
    tl ? `A${tl} ${tl} 0 0 1 ${x + tl},${y}` : "",
    "Z",
  ].join("");
}

/** A spur gear outline, centred on the origin. */
export function gearPath(teeth: number, outer: number, inner: number) {
  const step = (Math.PI * 2) / teeth;
  const p = (a: number, r: number) =>
    `${(Math.cos(a) * r).toFixed(2)},${(Math.sin(a) * r).toFixed(2)}`;
  const pts: string[] = [];
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    pts.push(
      p(a, inner),
      p(a + step * 0.12, outer),
      p(a + step * 0.42, outer),
      p(a + step * 0.54, inner),
    );
  }
  return `M${pts.join("L")}Z`;
}

export const dotted = {
  stroke: DOTTED,
  strokeDasharray: "0.01 4.5",
  strokeLinecap: "round" as const,
  strokeWidth: 1.4,
  fill: "none",
};

export const delay = (s: number) => ({ animationDelay: `${s}s` });

/* ----------------------------- Frame ------------------------------- */

export const OUTER_CROSSES: [x: string, y: string][] = [
  ["0%", "0%"],
  ["100%", "0%"],
  ["0%", "100%"],
  ["100%", "100%"],
];

export const COLUMN_CROSSES: [x: string, y: string][] = [
  ["33.333%", "0%"],
  ["66.667%", "0%"],
  ["33.333%", "100%"],
  ["66.667%", "100%"],
];

export function Cross({
  x,
  y,
  desktopOnly = false,
}: {
  x: string;
  y: string;
  desktopOnly?: boolean;
}) {
  return (
    <svg
      aria-hidden
      className={`pointer-events-none absolute z-10 size-[15px] text-black/45 ${desktopOnly ? "hidden lg:block" : ""}`}
      fill="none"
      style={{ left: `calc(${x} - 7.5px)`, top: `calc(${y} - 7.5px)` }}
      viewBox="0 0 15 15"
    >
      <path d="M7.5 0v15M0 7.5h15" stroke="currentColor" strokeWidth={1} />
    </svg>
  );
}
