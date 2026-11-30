import Link from "next/link";
import type { ReactNode } from "react";
import {
  ArrowRight01Icon,
  Globe02Icon,
  Link01Icon,
  WhatsappIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import styles from "./AgentsWays.module.css";

import {
  Box,
  COLUMN_CROSSES,
  Cross,
  Cylinder,
  FAINT,
  FlatIcon,
  GREY,
  INK,
  OUTER_CROSSES,
  SURFACE,
  type Vec,
  delay,
  dotted,
  gearPath,
  makeIso,
  roundRect,
} from "./iso";
/* ---------------------------- Console ----------------------------- */
/* A machine on a plate: knowledge blades slot in, the dial indexes,
   gears turn, and signals run out to each channel's port.          */

const C = (() => {
  const g = makeIso(166, 180);
  const PLATE = 8;
  const TOP = PLATE + 36;
  // Traces leave the unit's right face, bend at right angles, and end in a port each.
  const channels = [
    { label: "Link", icon: Link01Icon, from: -20, to: -52 },
    { label: "Website", icon: Globe02Icon, from: 0, to: 0 },
    { label: "WhatsApp", icon: WhatsappIcon, from: 20, to: 52 },
  ].map((c) => {
    const trace = [
      g.at(30, c.from, PLATE),
      g.at(46, c.from, PLATE),
      g.at(46, c.to, PLATE),
      g.at(64, c.to, PLATE),
    ];
    const lead = g.at(86, c.to, PLATE + 5);
    const tip = g.at(118, c.to, PLATE + 5);
    return {
      ...c,
      trace: `M${trace.map((v) => `${v[0].toFixed(1)},${v[1].toFixed(1)}`).join("L")}`,
      port: g.box(64, c.to - 11, 22, 22, 10, PLATE),
      lead,
      leader: `M${lead[0]},${lead[1]}L${tip[0]},${tip[1]}`,
      // Standing variant (text on the vertical plane along +x, glyphs upright):
      //   `matrix(${COS30} 0.5 0 1 ${at(122, to, PLATE + 1)})`
      // Flat variant: printed on the plane itself, like a floor marking.
      textTransform: `${g.flat(PLATE + 5)} translate(122 ${c.to + 4})`,
    };
  });
  const dots: Vec[] = [];
  for (let i = -80; i <= 80; i += 16)
    for (let j = -80; j <= 80; j += 16) dots.push([i, j]);
  return {
    g,
    PLATE,
    TOP,
    plate: g.box(-90, -90, 180, 180, PLATE),
    dots,
    unit: g.box(-30, -30, 60, 60, 36, PLATE),
    blades: [-24, -6, 12].map((x) => ({
      x,
      faces: g.box(x, 30, 12, 16, 24, PLATE + 6),
    })),
    rails: [-18, 0, 18].map((x) =>
      g.line(g.at(x, 50, PLATE), g.at(x, 86, PLATE)),
    ),
    channels,
    gearA: gearPath(12, 16, 13),
    gearB: gearPath(9, 12.5, 10),
  };
})();

function ConsoleVisual() {
  const { g, PLATE, TOP } = C;
  return (
    <svg aria-hidden className={styles.scene} fill="none" viewBox="0 0 400 320">
      <Box faces={C.plate} stroke={INK} />

      {/* Plate surface: hole grid and gears. */}
      <g transform={g.flat(PLATE)}>
        {C.dots.map(([x, y]) => (
          <circle cx={x} cy={y} fill={FAINT} key={`${x}:${y}`} r={1} />
        ))}
        <g transform="translate(-66 26)">
          <g className={styles.gearA}>
            <path
              d={C.gearA}
              fill={SURFACE}
              stroke={INK}
              strokeLinejoin="round"
              strokeWidth={1.1}
            />
            <circle r={4} stroke={INK} strokeWidth={1.1} />
            <path
              d="M0,-9V-6M0,6V9M-9,0H-6M6,0H9"
              stroke={GREY}
              strokeWidth={1.1}
            />
          </g>
        </g>
        <g transform="translate(-66 51.75) rotate(20)">
          <g className={styles.gearB}>
            <path
              d={C.gearB}
              fill={SURFACE}
              stroke={GREY}
              strokeLinejoin="round"
              strokeWidth={1.1}
            />
            <circle r={3} stroke={GREY} strokeWidth={1.1} />
          </g>
        </g>
      </g>
      {C.rails.map((d) => (
        <path d={d} key={d} {...dotted} />
      ))}
      {C.channels.map((c) => (
        <path
          d={c.trace}
          key={c.label}
          stroke={GREY}
          strokeLinejoin="round"
          strokeWidth={1.2}
        />
      ))}

      {/* The unit and its indexing dial. */}
      <Box faces={C.unit} stroke={INK} />
      <g transform={g.flat(TOP)}>
        <path
          d="M-26,-26h52v52h-52z"
          stroke={FAINT}
          strokeDasharray="2 3"
          strokeWidth={1}
        />
        <g>
          <circle r={15} stroke={INK} strokeWidth={1.1} />
          {Array.from({ length: 12 }, (_, i) => (
            <path
              d="M12,0H15"
              key={i}
              stroke={GREY}
              strokeWidth={1.1}
              transform={`rotate(${i * 30})`}
            />
          ))}
          <g className={styles.dial}>
            <path
              d="M0,0H10"
              stroke={INK}
              strokeLinecap="round"
              strokeWidth={1.6}
            />
          </g>
          <circle fill={INK} r={1.8} />
        </g>
      </g>

      {/* Knowledge blades slide into the slots on the front face. */}
      {C.blades.map((b, i) => (
        <g className={styles.blade} key={b.x} style={delay(i * 0.25)}>
          <Box faces={b.faces} stroke={i === 0 ? INK : GREY} />
        </g>
      ))}

      {/* Out to the channels: a signal runs each trace into its port. */}
      {C.channels.map((c, i) => (
        <path
          className={styles.signal}
          d={c.trace}
          key={c.label}
          pathLength={100}
          stroke={INK}
          strokeLinecap="round"
          strokeWidth={4.5}
          style={delay(2 + i * 0.3)}
        />
      ))}
      {C.channels.map((c, i) => (
        <g key={c.label}>
          <g className={styles.ping} style={delay(2 + i * 0.3)}>
            <Box faces={c.port} />
            {/* The channel's icon, printed flat on the port's top face. */}
            <g
              transform={`${g.flat(PLATE + 10)} translate(${75 - 9} ${c.to - 9}) scale(0.75)`}
            >
              <FlatIcon icon={c.icon} />
            </g>
          </g>
          <path d={c.leader} {...dotted} />
          <circle cx={c.lead[0]} cy={c.lead[1]} fill={INK} r={1.6} />
          <text fill={INK} fontSize={11} transform={c.textTransform}>
            {c.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

/* ---------------------------- Agent API ---------------------------- */
/* An exploded stack on four guide posts. A request rises through it,
   then the plates press together and part again.                     */

const A = (() => {
  const g = makeIso(238);
  const T = 6;
  const chipsAt: Vec[] = [
    [-32, -32],
    [0, -32],
    [32, -32],
    [-32, 0],
    [32, 0],
    [-32, 32],
    [0, 32],
    [32, 32],
  ];
  const layers = [
    { label: "HTTP", z: 0, lift: "", hl: 0.2 },
    { label: "SDK", z: 60, lift: styles.liftMid, hl: 1.05 },
    { label: "UI", z: 120, lift: styles.liftTop, hl: 2.15 },
  ].map((l) => {
    const corner = g.at(70, -70, l.z + T);
    return {
      ...l,
      slab: g.box(-70, -70, 140, 140, T, l.z),
      flat: g.flat(l.z + T),
      corner,
      chips: chipsAt.map(([x, y]) => g.box(x - 7, y - 7, 14, 14, 5, l.z + T)),
      // One hop per gap: from the plate below up into this one.
      packet:
        l.z > 0
          ? {
              faces: g.box(-5, -5, 10, 10, 10, l.z - 60 + T),
              delay: l.z === 60 ? 0 : 1.1,
            }
          : null,
    };
  });
  return {
    g,
    T,
    layers,
    posts: [
      [-70, -70],
      [70, -70],
      [-70, 70],
      [70, 70],
    ].map(([x, y]) => g.line(g.at(x, y, -10), g.at(x, y, 140))),
    spine: g.line(g.at(0, 0, T), g.at(0, 0, 120 + T)),
  };
})();

function ApiVisual() {
  const dimX = 352;
  return (
    <svg aria-hidden className={styles.scene} fill="none" viewBox="0 0 400 320">
      {A.posts.map((d) => (
        <path d={d} key={d} {...dotted} stroke={FAINT} />
      ))}
      <path d={A.spine} {...dotted} />
      <path
        d={`M${dimX},${A.layers[2].corner[1] - 6}V${A.layers[0].corner[1] + 6}`}
        stroke={FAINT}
        strokeWidth={1}
      />

      {A.layers.map((l) => (
        <g className={l.lift} key={l.label}>
          {l.packet ? (
            // The request rises through each gap under this plate, so the plate hides it as it arrives.
            <g className={styles.packet} style={delay(l.packet.delay)}>
              <Box faces={l.packet.faces} stroke={INK} />
            </g>
          ) : null}
          <g className={styles.hl} style={delay(l.hl)}>
            <Box faces={l.slab} />
          </g>
          <g transform={l.flat}>
            {[
              [-62, -62],
              [62, -62],
              [-62, 62],
              [62, 62],
            ].map(([x, y]) => (
              <g key={`${x}:${y}`} transform={`translate(${x} ${y})`}>
                <circle r={3} stroke={GREY} strokeWidth={1.1} />
                <path d="M-1.6,0H1.6" stroke={GREY} strokeWidth={1} />
              </g>
            ))}
            {l.label === "UI" ? null : (
              <circle r={5} stroke={INK} strokeWidth={1.1} />
            )}
            {l.label === "HTTP" ? (
              <>
                <path
                  d="M-52,-52h104v104h-104z"
                  stroke={FAINT}
                  strokeDasharray="2 3"
                  strokeWidth={1}
                />
                {[-44, -22, 0, 22, 44].map((x) => (
                  <rect
                    height={7}
                    key={x}
                    stroke={GREY}
                    strokeWidth={1.1}
                    width={12}
                    x={x - 6}
                    y={42}
                  />
                ))}
                {[-44, -22, 0, 22, 44].map((y) => (
                  <rect
                    height={12}
                    key={y}
                    stroke={GREY}
                    strokeWidth={1.1}
                    width={7}
                    x={42}
                    y={y - 6}
                  />
                ))}
              </>
            ) : null}
            {l.label === "SDK" ? (
              <path
                d="M0,0L-32,-32M0,0L0,-32M0,0L32,-32M0,0L-32,0M0,0L32,0M0,0L-32,32M0,0L0,32M0,0L32,32"
                {...dotted}
                stroke={GREY}
                strokeWidth={1.2}
              />
            ) : null}
            {l.label === "UI" ? (
              <>
                {/* A chat window: header with controls, a conversation, and the prompt bar. */}
                <path
                  d={roundRect(-54, -54, 108, 108, [6, 6, 6, 6])}
                  stroke={GREY}
                  strokeWidth={1.1}
                />
                <path d="M-54,-42h108" stroke={GREY} strokeWidth={1.1} />
                {[-47, -42, -37].map((x) => (
                  <circle
                    cx={x}
                    cy={-48}
                    key={x}
                    r={1.6}
                    stroke={GREY}
                    strokeWidth={1}
                  />
                ))}
                <path
                  d="M-12,-48h24"
                  stroke={FAINT}
                  strokeLinecap="round"
                  strokeWidth={2}
                />

                {/* Assistant: square bottom-left corner. */}
                <path
                  d={roundRect(-46, -34, 52, 16, [6, 6, 6, 0])}
                  fill={SURFACE}
                  stroke={GREY}
                  strokeWidth={1.1}
                />
                <path
                  d="M-40,-28.5h38M-40,-23.5h26"
                  stroke={FAINT}
                  strokeLinecap="round"
                  strokeWidth={1.6}
                />
                {/* User: square top-right corner. */}
                <path
                  d={roundRect(6, -12, 40, 12, [6, 0, 6, 6])}
                  fill="#e6e6e6"
                  stroke={GREY}
                  strokeWidth={1.1}
                />
                <path
                  d="M12,-6h26"
                  stroke="#bdbdbd"
                  strokeLinecap="round"
                  strokeWidth={1.6}
                />
                {/* Assistant again. */}
                <path
                  d={roundRect(-46, 6, 60, 16, [6, 6, 6, 0])}
                  fill={SURFACE}
                  stroke={GREY}
                  strokeWidth={1.1}
                />
                <path
                  d="M-40,11.5h46M-40,16.5h32"
                  stroke={FAINT}
                  strokeLinecap="round"
                  strokeWidth={1.6}
                />

                {/* Prompt: a pill with a send button. */}
                <path
                  d={roundRect(-46, 31, 92, 16, [8, 8, 8, 8])}
                  fill={SURFACE}
                  stroke={INK}
                  strokeWidth={1.1}
                />
                <path
                  d="M-38,39h30"
                  stroke={FAINT}
                  strokeLinecap="round"
                  strokeWidth={1.6}
                />
                <circle cx={38} cy={39} fill={INK} r={5.5} />
                <path
                  d="M38,41.6V36.4M35.8,38.4L38,36.2L40.2,38.4"
                  stroke="#fff"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.1}
                />
              </>
            ) : null}
          </g>
          {l.label === "SDK"
            ? l.chips.map((faces, i) => (
                <Box
                  faces={faces}
                  key={i}
                  stroke={i === 0 || i === 7 ? INK : GREY}
                />
              ))
            : null}
          <path
            d={`M${l.corner[0] + 5},${l.corner[1]}H${dimX - 8}`}
            {...dotted}
          />
          <path
            d={`M${dimX - 5},${l.corner[1]}H${dimX + 5}`}
            stroke={INK}
            strokeWidth={1.2}
          />
          <text
            dominantBaseline="middle"
            fill={INK}
            fontSize={12}
            x={dimX + 9}
            y={l.corner[1]}
          >
            {l.label}
          </text>
        </g>
      ))}
    </svg>
  );
}

/* ------------------------- Embedded Agents ------------------------- */
/* An indexing hub turns to each customer's pod in turn and runs a
   shuttle down that customer's own rail.                             */

const E = (() => {
  const g = makeIso(170);
  const D = 84;
  const tenants = [
    { x: D, y: -D, angle: -45 },
    { x: D, y: D, angle: 45 },
    { x: -D, y: D, angle: 135 },
    { x: -D, y: -D, angle: 225 },
  ].map((t, i) => ({
    ...t,
    delay: i * 2,
    slab: g.box(t.x - 26, t.y - 26, 52, 52, 5),
    agent: g.box(t.x - 20, t.y - 20, 22, 22, 22, 5),
    store: g.cyl(t.x + 11, t.y + 11, 5, 7, 18, [6, 12]),
    flat: g.flat(5),
  }));
  return {
    g,
    tenants,
    order: [...tenants].sort((a, b) => a.x + a.y - (b.x + b.y)),
    hubSlab: g.box(-28, -28, 56, 56, 6),
    hub: g.box(-18, -18, 36, 36, 24, 6),
  };
})();

function EmbeddedVisual() {
  const { g, tenants, order } = E;
  const ties = Array.from({ length: 8 }, (_, i) => 45 + i * 5);
  const pod = (t: (typeof tenants)[number]) => (
    <g className={styles.tenant} key={t.angle} style={delay(t.delay)}>
      <Box faces={t.slab} />
      <g strokeWidth={1} transform={t.flat}>
        <path d={`M${t.x - 22},${t.y - 22}h44v44h-44z`} strokeDasharray="2 3" />
      </g>
      <Box faces={t.agent} />
      <Cylinder c={t.store} />
    </g>
  );
  return (
    <svg aria-hidden className={styles.scene} fill="none" viewBox="0 0 400 320">
      {/* Ground: an orbit around the hub and one rail per customer. */}
      <g transform={g.flat(0)}>
        <circle r={52} {...dotted} stroke={FAINT} />
        {tenants.map((t) => (
          <g key={t.angle} transform={`rotate(${t.angle})`}>
            <path d="M41,-3.5H82M41,3.5H82" stroke={GREY} strokeWidth={1.1} />
            {ties.map((x) => (
              <path d={`M${x},-6V6`} key={x} stroke={FAINT} strokeWidth={1} />
            ))}
            <g className={styles.shuttle} style={delay(t.delay)}>
              <rect fill={INK} height={8} width={9} x={-4.5} y={-4} />
            </g>
          </g>
        ))}
      </g>

      {order.map((t) =>
        t.x + t.y === 0 && t.x > 0 ? (
          <g key="hub">
            <Box faces={E.hubSlab} stroke={INK} />
            <Box faces={E.hub} stroke={INK} />
            <g transform={g.flat(30)}>
              <circle r={13} stroke={INK} strokeWidth={1.1} />
              {[-45, 45, 135, 225].map((a) => (
                <path
                  d="M10,0H13"
                  key={a}
                  stroke={GREY}
                  strokeWidth={1.2}
                  transform={`rotate(${a})`}
                />
              ))}
              <g className={styles.index}>
                <path
                  d="M0,0H9"
                  stroke={INK}
                  strokeLinecap="round"
                  strokeWidth={1.6}
                />
                <path d="M9,-2.5L12.5,0L9,2.5Z" fill={INK} />
              </g>
              <circle fill={INK} r={1.8} />
            </g>
            {pod(t)}
          </g>
        ) : (
          pod(t)
        ),
      )}
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Section                                                            */
/* ------------------------------------------------------------------ */

type Way = {
  name: string;
  body: string;
  href: string;
  visual: ReactNode;
};

const WAYS: Way[] = [
  {
    name: "Console agents",
    body: "Describe the job, add your knowledge and tools, and publish to your website, a link or WhatsApp.",
    href: "/docs/agents/overview",
    visual: <ConsoleVisual />,
  },
  {
    name: "Agent API",
    body: "Build agents in code. Call the API from any language, write them with the TypeScript SDK, and ship the chat with React.",
    href: "/docs/agents-api/overview",
    visual: <ApiVisual />,
  },
  {
    name: "Embedded Agents",
    body: "Give each of your customers their own agent, with separate data, approvals and usage billed per customer.",
    href: "/docs/embedded-agents/overview",
    visual: <EmbeddedVisual />,
  },
];

export function AgentsWays() {
  // No bottom padding: "What you can build" continues this frame directly below.
  return (
    <section className="px-4 sm:px-9">
      <div className="mx-auto max-w-7xl">
        <div className="relative border border-black/10">
          {/* Crosshairs on the frame's outer corners. */}
          {OUTER_CROSSES.map(([x, y]) => (
            <Cross key={`${x}-${y}`} x={x} y={y} />
          ))}
          <div className="border-b border-black/10 px-6 py-10 sm:px-8 sm:py-12">
            <h2 className="text-3xl leading-[1.1] font-medium tracking-[-0.03em] text-balance sm:text-4xl">
              Three ways to build.
            </h2>
          </div>

          <div className="relative">
            {/* Crosshairs where the columns meet the heading row and the bottom edge, on desktop. */}
            {COLUMN_CROSSES.map(([x, y]) => (
              <Cross desktopOnly key={`${x}-${y}`} x={x} y={y} />
            ))}
            <div className="grid grid-cols-1 gap-px bg-black/10 lg:grid-cols-3">
              {WAYS.map((way) => (
                <Link
                  className={`group flex flex-col bg-white transition-colors hover:bg-[#fafafa] ${styles.card}`}
                  href={way.href}
                  key={way.name}
                >
                  <div className="flex h-[22rem] items-center justify-center bg-[#fbfbfb] p-6 sm:h-[24rem] sm:p-8">
                    {way.visual}
                  </div>
                  <div className="flex flex-1 flex-col p-6 sm:p-8">
                    <h3 className="text-lg font-medium tracking-tight">
                      {way.name}
                    </h3>
                    <p className="mt-2 text-[15px] leading-relaxed text-black/60">
                      {way.body}
                    </p>
                    <span className="mt-auto inline-flex items-center gap-1 pt-6 text-sm font-medium">
                      Learn more
                      <HugeiconsIcon
                        className="transition-transform duration-200 group-hover:translate-x-0.5"
                        color="currentColor"
                        icon={ArrowRight01Icon}
                        size={16}
                        strokeWidth={1.8}
                      />
                    </span>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
