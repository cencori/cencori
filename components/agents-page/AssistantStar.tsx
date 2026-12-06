"use client";

import { useEffect, useRef } from "react";

/* The personal assistant card: a small faceted 3D star whose eyes follow the
   cursor anywhere on the page, above a liquid-glass pill that says Tensor.
   The star is drawn on a canvas and pauses when off screen. */

type Vec = { x: number; y: number; z: number };

const OUTER_R = 1.05;
const INNER_R = 0.48;
const DEPTH = 0.36;

function buildFaces(): Vec[][] {
  const points: Vec[] = [];
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? OUTER_R : INNER_R;
    points.push({ x: Math.cos(angle) * r, y: Math.sin(angle) * r, z: 0 });
  }
  const front = { x: 0, y: 0, z: DEPTH };
  const back = { x: 0, y: 0, z: -DEPTH };
  const faces: Vec[][] = [];
  for (let i = 0; i < 10; i++) {
    const next = (i + 1) % 10;
    faces.push([front, points[i], points[next]]);
    faces.push([back, points[next], points[i]]);
  }
  return faces;
}

function rotate(p: Vec, rx: number, ry: number): Vec {
  const cosY = Math.cos(ry);
  const sinY = Math.sin(ry);
  const x1 = p.x * cosY + p.z * sinY;
  const z1 = -p.x * sinY + p.z * cosY;
  const cosX = Math.cos(rx);
  const sinX = Math.sin(rx);
  return { x: x1, y: p.y * cosX - z1 * sinX, z: p.y * sinX + z1 * cosX };
}

const LIGHT = (() => {
  const l = { x: -0.45, y: -0.6, z: 0.7 };
  const len = Math.hypot(l.x, l.y, l.z);
  return { x: l.x / len, y: l.y / len, z: l.z / len };
})();

export function AssistantStar() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !canvas.parentElement) return;
    const parent = canvas.parentElement;

    const faces = buildFaces();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 400;
    let height = 368;
    let dpr = 1;
    let mouseX = window.innerWidth / 2;
    let mouseY = window.innerHeight / 2;
    let lookX = 0;
    let lookY = 0;
    let time = 0;
    let visible = true;
    let frame = 0;

    const resize = () => {
      const rect = parent.getBoundingClientRect();
      width = Math.max(200, rect.width);
      height = Math.max(200, rect.height);
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(parent);
    resize();

    const onMove = (e: PointerEvent) => {
      mouseX = e.clientX;
      mouseY = e.clientY;
    };
    window.addEventListener("pointermove", onMove, { passive: true });

    const visibility = new IntersectionObserver(
      (entries) => {
        visible = entries[0].isIntersecting;
      },
      { threshold: 0.05 },
    );
    visibility.observe(canvas);

    const draw = () => {
      if (visible && !document.hidden) {
        const rect = canvas.getBoundingClientRect();
        const dx = (mouseX - (rect.left + rect.width / 2)) / Math.max(window.innerWidth * 0.45, 200);
        const dy = (mouseY - (rect.top + rect.height / 2)) / Math.max(window.innerHeight * 0.45, 200);
        lookX += (Math.max(-1, Math.min(1, dx)) - lookX) * 0.12;
        lookY += (Math.max(-1, Math.min(1, dy)) - lookY) * 0.12;
        if (!reduced) time += 0.02;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);

        const scale = Math.min(width, height) * 0.24;
        const centerX = width / 2;
        // Sits above the middle so the Tensor pill fits underneath.
        const centerY = height * 0.42 + (reduced ? 0 : Math.sin(time) * 4);
        const rotY = lookX * 0.28 + (reduced ? 0 : Math.sin(time * 0.6) * 0.06);
        const rotX = -lookY * 0.22;

        const projected = faces
          .map((tri) => {
            const r = tri.map((v) => rotate(v, rotX, rotY));
            const ax = r[1].x - r[0].x, ay = r[1].y - r[0].y, az = r[1].z - r[0].z;
            const bx = r[2].x - r[0].x, by = r[2].y - r[0].y, bz = r[2].z - r[0].z;
            const nx = ay * bz - az * by;
            const ny = az * bx - ax * bz;
            const nz = ax * by - ay * bx;
            const len = Math.hypot(nx, ny, nz) || 1;
            const diff = Math.max(0, (nx * LIGHT.x + ny * LIGHT.y + nz * LIGHT.z) / len);
            return { r, nz, diff, avgZ: (r[0].z + r[1].z + r[2].z) / 3 };
          })
          .filter((f) => f.nz > -0.05)
          .sort((a, b) => a.avgZ - b.avgZ);

        for (const f of projected) {
          const shade = Math.round(28 + f.diff * 52);
          ctx.fillStyle = `rgb(${shade}, ${shade}, ${shade})`;
          ctx.strokeStyle = `rgb(${shade + 8}, ${shade + 8}, ${shade + 8})`;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          f.r.forEach((v, i) => {
            const px = centerX + v.x * scale;
            const py = centerY + v.y * scale;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          });
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }

        for (const offset of [
          { x: -0.17, y: -0.02, z: DEPTH * 0.72 },
          { x: 0.17, y: -0.02, z: DEPTH * 0.72 },
        ]) {
          const ep = rotate(offset, rotX, rotY);
          const ex = centerX + ep.x * scale;
          const ey = centerY + ep.y * scale;
          const eyeR = scale * 0.135;

          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(ex, ey, eyeR, 0, Math.PI * 2);
          ctx.fill();

          const pupilR = eyeR * 0.52;
          const reach = eyeR - pupilR - 2;
          const px = ex + lookX * reach;
          const py = ey + lookY * reach;
          ctx.fillStyle = "#090909";
          ctx.beginPath();
          ctx.arc(px, py, pupilR, 0, Math.PI * 2);
          ctx.fill();

          ctx.fillStyle = "#ffffff";
          ctx.beginPath();
          ctx.arc(px - pupilR * 0.3, py - pupilR * 0.3, pupilR * 0.25, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      resizeObserver.disconnect();
      visibility.disconnect();
    };
  }, []);

  return (
    <div
      aria-label="A star with eyes that follow your cursor"
      className="relative h-full w-full max-w-[400px] bg-white"
      role="img"
    >
      <canvas className="block h-full w-full" ref={canvasRef} />
      {/* Liquid glass: a translucent body, a bright top rim, a soft inner glow and a drop shadow. */}
      <div className="absolute top-[68%] left-1/2 -translate-x-1/2 rounded-full border border-white/70 bg-gradient-to-b from-white/80 to-black/[0.04] px-6 py-2.5 text-[15px] font-medium tracking-tight text-black/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.95),inset_0_-1px_2px_rgba(0,0,0,0.06),inset_0_0_12px_rgba(255,255,255,0.6),0_1px_2px_rgba(0,0,0,0.06),0_8px_24px_-6px_rgba(0,0,0,0.18)] ring-1 ring-black/[0.06] backdrop-blur-xl backdrop-saturate-150">
        Tensor
      </div>
    </div>
  );
}
