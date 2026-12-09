import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { prefersReducedMotion } from "../lib/motion";

/**
 * The fabri: labelled agent cursors that build the page. Every piece of wording starts hidden;
 * as it comes on screen (on arrival and while scrolling) it joins a queue, an agent flies to it,
 * drags a dashed frame around it, and the content is etched in when the frame closes.
 *
 * Targets are any [data-swarm="VERB [NAME]"] element, plus every other block of text in the
 * header, main and footer, tagged automatically on each route. Hidden only while <html> has
 * .swarm-boot; anything left waiting on screen for SAFETY_MS appears anyway. Reduced motion: off.
 * Coordinates are document space, so frames and cursors scroll with the content.
 */

interface Agent {
  id: string;
  c: string;
}
const AGENTS: Agent[] = [
  { id: "FABER-I", c: "#6CCBE3" },
  { id: "AGENS-402", c: "#EB7A42" },
  { id: "SCRIBA", c: "#F1EFE7" },
  { id: "QUAESTOR", c: "#C9A06A" },
];

const ROOTS = "#root header, #main, #root footer";
const BLOCKS = "h1,h2,h3,h4,h5,p,ul,ol,dl,table,pre,blockquote,figure,form,a,button,label,input,select,textarea,[data-swarm]";
const SAFETY_MS = 3000;
// phones have two agents and little room: build quicker, and never keep text waiting as long
const small = () => window.innerWidth < 1024;
const safetyMs = () => (small() ? 1500 : SAFETY_MS);

interface Pos {
  x: number;
  y: number;
  ms: number;
}
interface Frame {
  key: number;
  agent: number;
  x: number;
  y: number;
  w: number;
  h: number;
  ms: number;
  gone: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

const isDone = (el: Element) => el.hasAttribute("data-swarm-done");

function verbFor(el: Element) {
  const t = el.tagName.toLowerCase();
  if (/^h[1-5]$/.test(t)) return "INSCRIBING [TITULUS]";
  if (t === "p" || t === "blockquote") return "WRITING [TEXT]";
  if (t === "ul" || t === "ol" || t === "dl") return "LISTING [ITEMS]";
  if (t === "table") return "TALLYING [TABLE]";
  if (t === "pre") return "COMPILING [CODE]";
  if (t === "a" || t === "button") return "STRIKING [LINK]";
  if (t === "figure" || t === "svg") return "CASTING [IMAGO]";
  if (t === "form" || t === "input" || t === "select" || t === "textarea" || t === "label") return "WIRING [INPUT]";
  return "ETCHING [LABEL]";
}

/** Tag every block of wording on the page that is not already inside a target. */
function tagPage() {
  const found = new Set<Element>();
  document.querySelectorAll(ROOTS).forEach((root) => {
    root.querySelectorAll(BLOCKS).forEach((el) => found.add(el));
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!n.textContent?.trim() || !n.parentElement) continue;
      const host = n.parentElement.closest("svg") ?? n.parentElement;
      if (!host.closest(BLOCKS)) found.add(host);
    }
  });
  const tall = window.innerHeight * 1.6;
  for (const el of found) {
    if (el.hasAttribute("data-swarm") || el.closest("[data-swarm-skip], .sr-only")) continue;
    // keep only the outermost: a list is built as one piece, not item by item
    let up = el.parentElement;
    while (up && !found.has(up)) up = up.parentElement;
    if (up) continue;
    if (el.getBoundingClientRect().height > tall) continue; // never hide a whole layout column
    el.setAttribute("data-swarm", verbFor(el));
  }
}

export function Swarm() {
  const loc = useLocation();
  const [enabled] = useState(() => typeof window !== "undefined" && !prefersReducedMotion());
  const [count, setCount] = useState(() => (typeof window !== "undefined" && window.innerWidth >= 1024 ? 4 : 2));
  const [pos, setPos] = useState<Pos[]>(() =>
    AGENTS.map((_, i) => ({ x: i % 2 ? (typeof window !== "undefined" ? window.innerWidth + 200 : 3000) : -320, y: 120 + i * 110, ms: 0 })),
  );
  const [status, setStatus] = useState<string[]>(() => AGENTS.map(() => "ARRIVING"));
  const [frames, setFrames] = useState<Frame[]>([]);
  const layer = useRef<HTMLDivElement>(null);
  const life = useRef(0);
  const fk = useRef(0);
  const at = useRef(AGENTS.map(() => ({ x: 0, y: 0 })));
  const queue = useRef(new Map<HTMLElement, number>()); // target -> when it came on screen
  const claimed = useRef(new Set<HTMLElement>());
  const io = useRef<IntersectionObserver | null>(null);
  const watched = useRef(new WeakSet<Element>());

  useEffect(() => {
    const on = () => setCount(window.innerWidth >= 1024 ? 4 : 2);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);

  // the overlay is fixed; its inner layer is shifted by the scroll so it lives in document space
  useEffect(() => {
    const on = () => {
      if (layer.current) layer.current.style.transform = `translate3d(0, ${-window.scrollY}px, 0)`;
    };
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);

  const move = useCallback((i: number, x: number, y: number, ms: number) => {
    const cx = clamp(x, 4, window.innerWidth - 150);
    const cy = Math.max(4, y);
    at.current[i] = { x: cx, y: cy };
    setPos((p) => p.map((q, k) => (k === i ? { x: cx, y: cy, ms } : q)));
  }, []);
  const say = useCallback((i: number, s: string) => setStatus((p) => (p[i] === s ? p : p.map((q, k) => (k === i ? s : q)))), []);

  const flash = (el: HTMLElement, cls: string) => {
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
  };

  const reveal = useCallback((el: HTMLElement) => {
    el.setAttribute("data-swarm-done", "");
    queue.current.delete(el);
    io.current?.unobserve(el);
    flash(el, "swarm-etch");
  }, []);

  const watch = useCallback(() => {
    document.querySelectorAll<HTMLElement>("[data-swarm]:not([data-swarm-done])").forEach((el) => {
      if (watched.current.has(el)) return;
      // inside a skipped area (menus, collapsed panels) nobody builds: never leave it hidden
      if (el.closest("[data-swarm-skip]")) {
        el.setAttribute("data-swarm-done", "");
        return;
      }
      watched.current.add(el);
      // a target holding other targets is only a container: show it, the agents build the inside
      if (el.querySelector("[data-swarm]")) {
        el.setAttribute("data-swarm-done", "");
        return;
      }
      io.current?.observe(el);
    });
  }, []);

  /** Fly to a target, drag its frame open, etch it in. */
  const build = useCallback(
    async (i: number, el: HTMLElement, token: number) => {
      const fast = small() || queue.current.size > 5;
      say(i, el.dataset.swarm ?? "BUILDING");
      let r = el.getBoundingClientRect();
      const tx = r.left + window.scrollX;
      const ty = r.top + window.scrollY;
      const dist = Math.hypot(tx - at.current[i].x, ty - at.current[i].y);
      const travel = clamp(dist * (fast ? 0.32 : 0.55), fast ? 140 : 240, fast ? 420 : 760);
      move(i, tx, ty, travel);
      await sleep(travel);
      if (life.current !== token || !el.isConnected || isDone(el)) return;
      r = el.getBoundingClientRect(); // layout may have settled while we flew
      const x = r.left + window.scrollX;
      const y = r.top + window.scrollY;
      const draw = fast ? 260 : 420;
      const key = ++fk.current;
      setFrames((f) => [...f, { key, agent: i, x, y, w: r.width, h: r.height, ms: draw, gone: false }]);
      move(i, x + r.width, y + r.height, draw);
      await sleep(draw + 30);
      if (life.current !== token) return;
      if (el.isConnected && !isDone(el)) reveal(el);
      void sleep(fast ? 220 : 520).then(() => {
        setFrames((f) => f.map((q) => (q.key === key ? { ...q, gone: true } : q)));
        return sleep(320).then(() => setFrames((f) => f.filter((q) => q.key !== key)));
      });
    },
    [move, reveal, say],
  );

  /** Next job for agent i: one of the topmost waiting targets, the nearest of those. */
  const pick = useCallback((i: number) => {
    const open = [...queue.current.keys()].filter((el) => el.isConnected && !claimed.current.has(el));
    if (!open.length) return null;
    const me = at.current[i];
    const near = open
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { el, top: r.top, left: r.left, d: Math.hypot(r.left + window.scrollX - me.x, r.top + window.scrollY - me.y) };
      })
      .sort((a, b) => a.top - b.top || a.left - b.left)
      .slice(0, 3)
      .sort((a, b) => a.d - b.d)[0];
    claimed.current.add(near.el);
    return near.el;
  }, []);

  const runAgent = useCallback(
    async (i: number, token: number) => {
      await sleep(i * 110);
      let idleSince = 0;
      const hasWork = () => [...queue.current.keys()].some((el) => !claimed.current.has(el));
      const busy = () => life.current !== token || hasWork();
      while (life.current === token) {
        const el = pick(i);
        if (el) {
          idleSince = 0;
          try {
            await build(i, el, token);
          } finally {
            claimed.current.delete(el);
          }
          continue;
        }
        // nothing to build: patrol the visible page, and drop it the moment work appears.
        // every idle turn waits at least once, so this loop can never spin without yielding
        await sleep(120);
        if (!idleSince) idleSince = Date.now();
        if (Date.now() - idleSince < 500 || busy()) continue;
        say(i, "PATROLLING");
        const seen = Array.from(document.querySelectorAll<HTMLElement>("[data-swarm-done]")).filter((t) => {
          const r = t.getBoundingClientRect();
          return r.top > 70 && r.bottom < window.innerHeight - 20 && r.width > 30;
        });
        const look = seen.length && Math.random() < 0.35 ? seen[Math.floor(Math.random() * seen.length)] : null;
        if (look) {
          const r = look.getBoundingClientRect();
          say(i, `INSPECTING ${look.dataset.swarm?.replace(/^\S+\s*/, "") ?? ""}`.trim());
          move(i, r.left + window.scrollX + r.width * 0.6, r.top + window.scrollY + r.height * 0.5, 1100);
          for (let t = 0; t < 1100 && !busy(); t += 120) await sleep(120);
          if (!busy()) flash(look, "swarm-lock");
        } else {
          move(i, rand(40, window.innerWidth - 220), window.scrollY + rand(110, window.innerHeight - 140), rand(1400, 2400));
        }
        const wait = rand(1400, 2600);
        for (let t = 0; t < wait && !busy(); t += 120) await sleep(120);
      }
    },
    [build, move, pick, say],
  );

  // keyboard focus (Tab, find-in-page) lands on wording at once: never on something still hidden
  useEffect(() => {
    if (!enabled) return;
    const on = (e: FocusEvent) => {
      const el = e.target instanceof Element ? e.target.closest("[data-swarm]:not([data-swarm-done])") : null;
      if (el instanceof HTMLElement) reveal(el);
    };
    document.addEventListener("focusin", on);
    return () => document.removeEventListener("focusin", on);
  }, [enabled, reveal]);

  // hide before paint on every page, then tag, queue and build
  useLayoutEffect(() => {
    if (!enabled) return;
    document.documentElement.classList.add("swarm-boot");
    tagPage();
  }, [enabled, loc.pathname]);

  useEffect(() => {
    if (!enabled) return;
    const token = ++life.current;
    queue.current.clear();
    claimed.current.clear();
    setFrames([]);

    io.current?.disconnect();
    watched.current = new WeakSet();
    io.current = new IntersectionObserver(
      (entries) => {
        const now = Date.now();
        for (const e of entries) {
          const el = e.target as HTMLElement;
          if (isDone(el)) continue;
          if (e.isIntersecting) {
            if (!queue.current.has(el)) queue.current.set(el, now);
          } else if (!claimed.current.has(el)) queue.current.delete(el);
        }
      },
      { rootMargin: "0px" },
    );
    watch();

    // lazy routes and first data arrive after this effect: tag them as they mount, before they paint
    const mo = new MutationObserver(() => {
      tagPage();
      watch();
    });
    document.querySelectorAll(ROOTS).forEach((r) => mo.observe(r, { childList: true, subtree: true }));
    const settle = setTimeout(() => mo.disconnect(), 2500);
    // never hold wording back: whatever waited too long on screen appears by itself
    const tick = setInterval(() => {
      watch();
      const now = Date.now();
      for (const [el, t] of queue.current) {
        if (!el.isConnected) queue.current.delete(el);
        else if (!claimed.current.has(el) && now - t > safetyMs()) reveal(el);
      }
    }, 300);

    AGENTS.slice(0, count).forEach((_, i) => void runAgent(i, token));
    return () => {
      life.current++;
      mo.disconnect();
      clearTimeout(settle);
      clearInterval(tick);
    };
  }, [enabled, count, loc.pathname, reveal, runAgent, watch]);

  // leaving the marketing pages (e.g. into /app) must never leave anything hidden
  useEffect(
    () => () => {
      io.current?.disconnect();
      document.documentElement.classList.remove("swarm-boot");
    },
    [],
  );

  if (!enabled) return null;
  const live = AGENTS.slice(0, count);

  return (
    <div aria-hidden data-swarm-overlay className="pointer-events-none fixed inset-0 z-[55] overflow-hidden">
      <div ref={layer} className="absolute left-0 top-0 h-0 w-full will-change-transform">
        {frames.map((f) => {
          const c = AGENTS[f.agent].c;
          return (
            <div
              key={f.key}
              className="absolute"
              style={{
                left: f.x,
                top: f.y,
                width: f.w,
                height: f.h,
                opacity: f.gone ? 0 : 1,
                outline: `1px dashed ${c}`,
                outlineOffset: 3,
                background: `${c}0f`,
                animation: `frame-draw ${f.ms}ms cubic-bezier(0.5,0,0.15,1) both`,
                transition: "opacity 300ms ease",
              }}
            >
              {[
                [-1, -1],
                [1, -1],
                [-1, 1],
                [1, 1],
              ].map(([dx, dy], n) => (
                <span
                  key={n}
                  className="absolute font-mono text-[10px] leading-none"
                  style={{ color: c, left: dx < 0 ? -7 : undefined, right: dx > 0 ? -7 : undefined, top: dy < 0 ? -8 : undefined, bottom: dy > 0 ? -8 : undefined }}
                >
                  +
                </span>
              ))}
              <span
                className="absolute -bottom-[5px] -left-[4px] translate-y-full whitespace-nowrap px-1.5 py-[2px] font-mono text-[10px] leading-none tracking-[0.04em]"
                style={{ background: "#041014", color: c, border: `1px solid ${c}55` }}
              >
                {Math.round(f.w)} × {Math.round(f.h)} px
              </span>
            </div>
          );
        })}
        {live.map((a, i) => (
          <div
            key={a.id}
            className="absolute left-0 top-0 will-change-transform"
            style={{ transform: `translate3d(${pos[i].x}px, ${pos[i].y}px, 0)`, transition: `transform ${pos[i].ms}ms cubic-bezier(0.5, 0, 0.15, 1)` }}
          >
            <svg width="17" height="19" viewBox="0 0 17 19" className="absolute -left-[2px] -top-[2px]">
              <path d="M2 2 L15 9.2 L8.9 10.6 L6.1 16.6 Z" fill={a.c} stroke="#041014" strokeWidth="1.6" strokeLinejoin="miter" />
            </svg>
            <div className="absolute left-[16px] top-[13px] flex min-w-[112px] flex-col shadow-[0_6px_16px_-6px_rgb(0_0_0/0.7)]">
              <span className="px-2 py-[3px] font-mono text-[10.5px] font-semibold leading-none tracking-[0.08em] text-[#041014]" style={{ background: a.c }}>
                {a.id}
              </span>
              <span className="whitespace-nowrap px-2 py-[3px] font-mono text-[9.5px] leading-none tracking-[0.08em]" style={{ background: "#041014ee", color: a.c, border: `1px solid ${a.c}66`, borderTop: "none" }}>
                {status[i]}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
