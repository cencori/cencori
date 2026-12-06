"use client";

import { useEffect, useRef, useState } from "react";
import { Note01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import styles from "./AssistantStar.module.css";

/* The personal assistant card: a chat between Tensor and its owner. At the top,
   Tensor is a small puffy lavender star with black oval eyes that follow the
   cursor anywhere on the page, sitting on a liquid-glass pill with its name.
   Below, Tensor sends the meeting rundown and Bola thanks it; the messages
   arrive one after another when the card scrolls into view. The star is shaded
   once into an offscreen sprite, then drawn on a canvas each frame; it pauses
   when off screen. */

const OUTER_R = 0.72;
const ROUND_R = 0.22;
const SPRITE = 440;
/** Drawn size of the star sprite, in CSS pixels (the star itself fills about two thirds of it). */
const STAR_SIZE = 96;
/** How far the pill rides up under the canvas; the star's lower tips sit on it. */
const PILL_OVERLAP = 10;

/** Signed distance to a rounded five-point star, top tip up (Inigo Quilez's sdStar). */
function starDistance(px: number, py: number): number {
  const r = OUTER_R - ROUND_R;
  const an = Math.PI / 5;
  const en = Math.PI / 2.7; // lower = fuller arms and softer inner corners
  const acx = Math.cos(an), acy = Math.sin(an);
  const ecx = Math.cos(en), ecy = Math.sin(en);
  const y0 = -py;
  const period = 2 * an;
  const a = Math.atan2(px, y0);
  const bn = (((a % period) + period) % period) - an;
  const len = Math.hypot(px, y0);
  let qx = len * Math.cos(bn) - r * acx;
  let qy = len * Math.abs(Math.sin(bn)) - r * acy;
  const t = Math.max(0, Math.min((r * acy) / ecy, -(qx * ecx + qy * ecy)));
  qx += ecx * t;
  qy += ecy * t;
  return Math.hypot(qx, qy) * Math.sign(qx) - ROUND_R;
}

function rawHeight(nx: number, ny: number): number {
  const d = starDistance(nx, ny);
  if (d >= 0) return 0;
  const inward = Math.min(1, -d / 0.52);
  const pillow = Math.sqrt(Math.max(0, 1 - Math.pow(1 - inward, 2.15)));
  const r = Math.hypot(nx, ny);
  const centerDome = Math.max(0, 1 - r * r * 0.65) * 0.24;
  return pillow * 0.82 + centerDome * inward;
}

// Averaged over a small ring so the crease along each arm's middle melts into a pillow.
const SOFT = 0.07;
const RING: [number, number][] = [
  [0, 0], [SOFT, 0], [-SOFT, 0], [0, SOFT], [0, -SOFT],
  [SOFT * 0.7, SOFT * 0.7], [-SOFT * 0.7, SOFT * 0.7], [SOFT * 0.7, -SOFT * 0.7], [-SOFT * 0.7, -SOFT * 0.7],
];
function height(nx: number, ny: number): number {
  let sum = 0;
  for (const [ox, oy] of RING) sum += rawHeight(nx + ox, ny + oy);
  return sum / RING.length;
}

/** Shades the inflated star once: soft key and fill lights, a lavender bounce from the pill, gloss and a rim glow. */
function buildStarSprite(size: number): HTMLCanvasElement | null {
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const octx = off.getContext("2d");
  if (!octx) return null;
  const img = octx.createImageData(size, size);
  const data = img.data;

  const l1 = [-0.44, -0.58, 0.68]; // soft top-left key
  const l2 = [0.55, 0.35, 0.75]; // subtle right fill
  const l3 = [0, 0.85, 0.52]; // lavender bounce from the pill
  const hLen = Math.hypot(l1[0], l1[1], l1[2] + 1);
  const half = [l1[0] / hLen, l1[1] / hLen, (l1[2] + 1) / hLen];
  const eps = 6 / size;
  const aa = 2.6 / size;

  for (let py = 0; py < size; py++) {
    const ny = (py / size - 0.5) * 2.15;
    for (let px = 0; px < size; px++) {
      const nx = (px / size - 0.5) * 2.15;
      const d = starDistance(nx, ny);
      if (d > aa) continue;

      const alpha = d < -aa ? 1 : Math.max(0, Math.min(1, (aa - d) / (2 * aa)));
      const hC = height(nx, ny);
      let vx = -((height(nx + eps, ny) - hC) / eps) * 0.52;
      let vy = -((height(nx, ny + eps) - hC) / eps) * 0.52;
      let vz = 1;
      const vLen = Math.hypot(vx, vy, vz);
      vx /= vLen; vy /= vLen; vz /= vLen;

      const ndl1 = Math.max(0, (vx * l1[0] + vy * l1[1] + vz * l1[2] + 0.38) / 1.38);
      const ndl2 = Math.max(0, (vx * l2[0] + vy * l2[1] + vz * l2[2] + 0.25) / 1.25);
      const ndl3 = Math.max(0, vx * l3[0] + vy * l3[1] + vz * l3[2]);
      const ndh = Math.max(0, vx * half[0] + vy * half[1] + vz * half[2]);
      const spec = (Math.pow(ndh, 14) * 0.26 + Math.pow(ndh, 48) * 0.22) * 255;
      const fresnel = Math.pow(1 - Math.max(0, vz), 2.4);

      const i = (py * size + px) * 4;
      data[i] = Math.min(255, Math.round(204 + ndl1 * 44 + ndl2 * 10 + fresnel * 24 + spec));
      data[i + 1] = Math.min(255, Math.round(190 + ndl1 * 48 + ndl2 * 12 + fresnel * 26 + spec));
      data[i + 2] = Math.min(255, Math.round(242 + ndl1 * 18 + ndl2 * 10 + ndl3 * 14 + fresnel * 22 + spec));
      data[i + 3] = Math.round(alpha * 255);
    }
  }
  octx.putImageData(img, 0, 0);
  return off;
}

export function AssistantStar() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);

  // Play the conversation once, the first time the card scrolls into view.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setShown(true);
          observer.disconnect();
        }
      },
      { threshold: 0.4 },
    );
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    const parent = canvas?.parentElement;
    if (!canvas || !ctx || !parent) return;
    const sprite = buildStarSprite(SPRITE);
    if (!sprite) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let width = 400;
    let h = 368;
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
      width = rect.width;
      h = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(h * dpr);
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
        const dx = (mouseX - (rect.left + rect.width / 2)) / Math.max(window.innerWidth * 0.35, 220);
        const dy = (mouseY - (rect.top + rect.height * 0.45)) / Math.max(window.innerHeight * 0.35, 220);
        lookX += (Math.max(-1, Math.min(1, dx)) - lookX) * 0.14;
        lookY += (Math.max(-1, Math.min(1, dy)) - lookY) * 0.14;
        if (!reduced) time += 0.028;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, h);

        const starSize = STAR_SIZE;
        const centerX = width / 2 + lookX * 2;
        const bob = reduced ? 0 : Math.sin(time) * 2.4;
        // Sits on the pill, its lower tips just overlapping the pill's top edge.
        const pillTop = h - PILL_OVERLAP;
        const centerY = pillTop - starSize * 0.235 + bob;
        const tilt = lookX * 0.045 + (reduced ? 0 : Math.sin(time * 0.5) * 0.015);

        // Soft contact shadow on the pill's top edge.
        const shadow = ctx.createRadialGradient(centerX, pillTop + 3, 4, centerX, pillTop + 3, starSize * 0.34);
        shadow.addColorStop(0, "rgba(118, 98, 174, 0.24)");
        shadow.addColorStop(0.6, "rgba(136, 118, 190, 0.10)");
        shadow.addColorStop(1, "rgba(136, 118, 190, 0)");
        ctx.fillStyle = shadow;
        ctx.beginPath();
        ctx.ellipse(centerX, pillTop + 3, starSize * 0.34, 5, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(tilt);
        ctx.drawImage(sprite, -starSize / 2, -starSize / 2, starSize, starSize);

        // Black oval eyes that follow the cursor, with an occasional blink.
        const blink = time % 5.8;
        const blinkScale =
          !reduced && blink > 5.62 ? Math.max(0.12, Math.abs(Math.cos(((blink - 5.62) / 0.18) * Math.PI))) : 1;
        ctx.fillStyle = "#111016";
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(
            side * starSize * 0.088 + lookX * starSize * 0.062,
            starSize * 0.025 + lookY * starSize * 0.046,
            starSize * 0.028,
            starSize * 0.046 * blinkScale,
            0,
            0,
            Math.PI * 2,
          );
          ctx.fill();
        }
        ctx.restore();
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
    <div className={styles.panel} ref={panelRef}>
      <div className={styles.assistant}>
        <div aria-hidden="true" className={styles.avatar}>
          <canvas className={styles.canvas} ref={canvasRef} />
        </div>
        <div className={styles.pill}>
          <span className={styles.label}>Tensor</span>
        </div>
      </div>

      <div className={`${styles.chat} ${shown ? styles.shown : ""}`}>
        <div className={`${styles.attachment} ${styles.step1}`}>
          <span className={styles.attachmentIcon}>
            <HugeiconsIcon icon={Note01Icon} size={18} strokeWidth={1.75} />
          </span>
          <span>
            <span className={styles.attachmentTitle}>Product sync notes</span>
            <span className={styles.attachmentMeta}>Meeting summary</span>
          </span>
        </div>
        <p className={`${styles.bubble} ${styles.step2}`}>
          Hey Bola, here&apos;s the rundown of how the meeting went. Ada signed off on the <strong>launch for the 14th</strong>,
          pricing moves to next week, and I&apos;ve put both on your calendar.
        </p>
        <p className={`${styles.reply} ${styles.step3}`}>Thank you, Tensor, that was helpful.</p>
      </div>
    </div>
  );
}
