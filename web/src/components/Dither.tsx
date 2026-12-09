import { useEffect, useRef } from "react";
import { prefersReducedMotion } from "../lib/motion";

// 8x8 Bayer matrix, normalised to (0,1).
const BAYER = (() => {
  const m = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9, 41,
    51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
  ];
  return Float32Array.from(m, (v) => (v + 0.5) / 64);
})();

const MARBLE = "#E9E2D6";
const EMBER = "#6CCBE3";
const HOT = "#D6F3FA";
const FLAME = "#EB7A42";

interface Props {
  src: string;
  /** Size of one dither cell in CSS pixels. */
  cell?: number;
  /** Colour warm parts of the image in ember instead of marble. */
  warm?: boolean;
  /** Pointer heats the stone: nearby cells glow ember. */
  heat?: boolean;
  /** Where to anchor the crop (0..1) when the box and image ratios differ. */
  focusX?: number;
  focusY?: number;
  gamma?: number;
  /** Crop into the image: 1 shows all of it, 1.5 fills the box with the middle two thirds. */
  zoom?: number;
  className?: string;
  label: string;
}

/**
 * A photograph rendered as an ordered-dither dot screen. It resolves bottom-up on load, like heat
 * rising, then stays still. The canvas sizes itself to its box; nothing animates under reduced motion.
 */
export function Dither({ src, cell = 3, warm = false, heat = false, focusX = 0.5, focusY = 0.5, gamma = 0.95, zoom = 1, className = "", label }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current;
    const canvas = cv.current;
    if (!el || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduce = prefersReducedMotion();
    const img = new Image();
    img.decoding = "async";
    img.src = src;

    let cols = 0;
    let rows = 0;
    let dpr = 1;
    let lum = new Float32Array(0);
    let hue = new Float32Array(0);
    let delay = new Float32Array(0);
    let progress = reduce ? 2 : 0;
    let pointer: { x: number; y: number } | null = null;
    let heatAmt = 0;
    let raf = 0;
    let alive = true;

    const sample = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h || !img.naturalWidth) return false;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      cols = Math.floor(w / cell);
      rows = Math.floor(h / cell);
      canvas.width = Math.round(cols * cell * dpr);
      canvas.height = Math.round(rows * cell * dpr);
      canvas.style.width = `${cols * cell}px`;
      canvas.style.height = `${rows * cell}px`;
      // cover-crop the image into a cols x rows buffer
      const off = document.createElement("canvas");
      off.width = cols;
      off.height = rows;
      const o = off.getContext("2d", { willReadFrequently: true });
      if (!o) return false;
      const ir = img.naturalWidth / img.naturalHeight;
      const br = cols / rows;
      let sw = img.naturalWidth;
      let sh = img.naturalHeight;
      if (ir > br) sw = sh * br;
      else sh = sw / br;
      sw /= zoom;
      sh /= zoom;
      const sx = (img.naturalWidth - sw) * focusX;
      const sy = (img.naturalHeight - sh) * focusY;
      o.drawImage(img, sx, sy, sw, sh, 0, 0, cols, rows);
      const d = o.getImageData(0, 0, cols, rows).data;
      const n = cols * rows;
      lum = new Float32Array(n);
      hue = new Float32Array(n);
      delay = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const r = d[i * 4] / 255;
        const g = d[i * 4 + 1] / 255;
        const b = d[i * 4 + 2] / 255;
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        lum[i] = Math.pow(Math.min(1, Math.max(0, (l - 0.05) / 0.72)), gamma);
        hue[i] = warm ? Math.max(0, r - b) : 0;
        const y = Math.floor(i / cols);
        delay[i] = (1 - y / rows) * 0.62 + Math.random() * 0.28;
      }
      return true;
    };

    const draw = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const s = cell * dpr;
      const dot = Math.max(1, (cell - 1) * dpr);
      const R = 90;
      const marble = new Path2D();
      const ember = new Path2D();
      const hot = new Path2D();
      const fire = new Path2D();
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          let l = lum[i];
          if (l <= 0.004) continue;
          const local = Math.min(1, Math.max(0, (progress - delay[i]) / 0.22));
          if (local <= 0) continue;
          l *= local;
          let heated = 0;
          if (pointer && heatAmt > 0) {
            const dx = x * cell - pointer.x;
            const dy = y * cell - pointer.y;
            const dd = dx * dx + dy * dy;
            if (dd < R * R) heated = (1 - Math.sqrt(dd) / R) * heatAmt;
          }
          if (heated > 0) l = Math.min(1, l + heated * 0.35);
          if (l <= BAYER[(y & 7) * 8 + (x & 7)]) continue;
          const px = x * s;
          const py = y * s;
          if (heated > 0.45) hot.rect(px, py, dot, dot);
          else if (hue[i] > 0.16) fire.rect(px, py, dot, dot);
          else if (heated > 0.12 || local < 1) ember.rect(px, py, dot, dot);
          else marble.rect(px, py, dot, dot);
        }
      }
      ctx.fillStyle = MARBLE;
      ctx.fill(marble);
      ctx.fillStyle = EMBER;
      ctx.fill(ember);
      ctx.fillStyle = HOT;
      ctx.fill(hot);
      ctx.fillStyle = FLAME;
      ctx.fill(fire);
    };

    const start = performance.now();
    const tick = (now: number) => {
      if (!alive) return;
      const t = Math.min(1, (now - start) / 1500);
      progress = (1 - Math.pow(1 - t, 3)) * 1.25;
      draw();
      if (t < 1) raf = requestAnimationFrame(tick);
      else raf = 0;
    };

    const boot = () => {
      if (!sample()) return;
      if (reduce) draw();
      else raf = requestAnimationFrame(tick);
    };
    img.onload = boot;

    const ro = new ResizeObserver(() => {
      if (!img.complete || !img.naturalWidth) return;
      if (sample()) draw();
    });
    ro.observe(el);

    // heat follows the pointer (mouse only, never touch)
    let heatRaf = 0;
    const schedule = () => {
      if (heatRaf) return;
      heatRaf = requestAnimationFrame(() => {
        heatRaf = 0;
        draw();
      });
    };
    let fade = 0;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || progress < 1) return;
      const r = canvas.getBoundingClientRect();
      pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
      heatAmt = 1;
      cancelAnimationFrame(fade);
      schedule();
    };
    const onLeave = () => {
      const from = performance.now();
      const step = (now: number) => {
        heatAmt = Math.max(0, 1 - (now - from) / 450);
        draw();
        if (heatAmt > 0) fade = requestAnimationFrame(step);
        else pointer = null;
      };
      fade = requestAnimationFrame(step);
    };
    if (heat && !reduce) {
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerleave", onLeave);
    }

    return () => {
      alive = false;
      img.onload = null;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(heatRaf);
      cancelAnimationFrame(fade);
      ro.disconnect();
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
    };
  }, [src, cell, warm, heat, focusX, focusY, gamma, zoom]);

  return (
    <div ref={box} className={`relative overflow-hidden ${className}`} role="img" aria-label={label}>
      <canvas ref={cv} className="absolute inset-0 block" aria-hidden />
    </div>
  );
}
