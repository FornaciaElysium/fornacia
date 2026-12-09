import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Check, Copy } from "lucide-react";
import { toRoman, useInView, useReducedMotion } from "../lib/motion";
import { useElysiumBlock } from "../lib/chain";

type BtnKind = "primary" | "secondary" | "quiet";
const btnBase =
  "group/btn relative inline-flex h-11 select-none items-center justify-center gap-2.5 whitespace-nowrap px-5 text-[14.5px] font-medium tracking-[0.005em] transition-[background-color,border-color,color,box-shadow,transform] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.98] disabled:pointer-events-none";
const btnKinds: Record<BtnKind, string> = {
  primary:
    "chamfer rounded-[2px] bg-aqua text-obsidian hover:bg-aqua-hot hover:shadow-[0_0_32px_-6px_rgb(108_203_227/0.7)] disabled:bg-seam disabled:text-marble-3",
  secondary:
    "rounded-[2px] border border-seam-2 text-marble hover:border-marble-3 hover:bg-white/[0.03] hover:shadow-[inset_0_0_0_3px_var(--color-obsidian),inset_0_0_0_4px_var(--color-seam-2)] disabled:text-marble-3",
  quiet: "h-auto px-0 text-marble-2 underline decoration-seam-2 underline-offset-4 hover:text-marble hover:decoration-marble-3",
};

interface BtnProps {
  kind?: BtnKind;
  to?: string;
  href?: string;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
  arrow?: boolean;
  disabled?: boolean;
  type?: "button" | "submit";
}

export function Button({ kind = "primary", to, href, onClick, children, className = "", arrow, disabled, type = "button" }: BtnProps) {
  const cls = `${btnBase} ${btnKinds[kind]} ${className}`;
  const inner = (
    <>
      {kind === "primary" && (
        <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
          <span className="absolute -inset-y-2 -left-1/2 w-1/3 -skew-x-12 bg-white/25 opacity-0 group-hover/btn:animate-[sheen_700ms_var(--ease-out)_1]" />
        </span>
      )}
      <span className="relative inline-flex items-center gap-2.5">{children}</span>
      {arrow && <ArrowUpRight aria-hidden className="relative size-4 transition-transform duration-[160ms] group-hover/btn:translate-x-0.5 group-hover/btn:-translate-y-0.5" strokeWidth={1.75} />}
    </>
  );
  if (to) return <Link to={to} className={cls}>{inner}</Link>;
  if (href)
    return (
      <a href={href} className={cls} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer">
        {inner}
      </a>
    );
  return (
    <button type={type} onClick={onClick} className={cls} disabled={disabled}>
      {inner}
    </button>
  );
}

export function Label({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`label ${className}`}>{children}</span>;
}

type Tone = "live" | "soon" | "planned" | "error" | "ember";
const toneDot: Record<Tone, string> = {
  live: "bg-verdigris",
  soon: "bg-ochre",
  planned: "bg-marble-3",
  error: "bg-cinnabar",
  ember: "bg-aqua",
};

export function Dot({ tone = "live", ping }: { tone?: Tone; ping?: boolean }) {
  return (
    <span aria-hidden className="relative inline-flex size-1.5 shrink-0">
      {ping && <span className={`absolute inset-0 rounded-full ${toneDot[tone]} animate-[ping-ring_2.2s_var(--ease-out)_infinite]`} />}
      <span className={`relative size-1.5 rounded-full ${toneDot[tone]}`} />
    </span>
  );
}

export function Chip({ children, tone, className = "", ping }: { children: ReactNode; tone?: Tone; className?: string; ping?: boolean }) {
  return (
    <span className={`inline-flex h-7 items-center gap-2 rounded-[2px] border border-seam bg-slate px-2.5 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-2 ${className}`}>
      {tone && <Dot tone={tone} ping={ping} />}
      {children}
    </span>
  );
}

/** Chapter opener: inscription stamp, rule, numeral. */
export function Chapter({ n, name, children, className = "" }: { n: number; name: string; children?: ReactNode; className?: string }) {
  return (
    <div className={`flex items-center gap-4 ${className}`} data-reveal>
      <span className="inscription font-inscription text-[12px] font-semibold text-bronze">Caput {toRoman(n)}</span>
      <span className="h-px w-10 bg-bronze-dim" />
      <span className="label text-marble-2">{name}</span>
      {children}
    </div>
  );
}

export function Heading({ children, className = "", as: As = "h2" }: { children: ReactNode; className?: string; as?: "h1" | "h2" | "h3" }) {
  return (
    <As className={`display text-[34px] sm:text-[42px] lg:text-[52px] text-marble ${className}`} data-reveal data-swarm="INSCRIBING [TITULUS]">
      {children}
    </As>
  );
}

export function Lead({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <p className={`max-w-[60ch] text-[17px] leading-[1.6] text-marble-2 sm:text-[18.5px] ${className}`} data-reveal data-swarm="WRITING [ARGUMENT]" style={{ "--i": 1 } as React.CSSProperties}>
      {children}
    </p>
  );
}

/** A framed art plate with corner ticks and a mono caption, like a museum label. */
export function Plate({ children, caption, className = "" }: { children: ReactNode; caption?: ReactNode; className?: string }) {
  return (
    <figure className={`relative ${className}`} data-swarm="CASTING [IMAGO]">
      <div className="relative h-full border border-seam bg-basalt">
        {children}
        {["left-0 top-0 border-l border-t", "right-0 top-0 border-r border-t", "left-0 bottom-0 border-l border-b", "right-0 bottom-0 border-r border-b"].map((c) => (
          <span key={c} aria-hidden className={`absolute size-2.5 border-bronze/70 ${c} -m-px`} />
        ))}
      </div>
      {caption && <figcaption className="mt-3 flex items-center justify-between gap-4 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">{caption}</figcaption>}
    </figure>
  );
}

/**
 * A number whose digits roll into place the first time it is seen (an odometer), then stay put.
 * Non-digit characters ($ , . %) sit still. Shows the final value immediately under reduced motion.
 */
export function Odometer({ value, className = "" }: { value: string; className?: string }) {
  const [ref, inView] = useInView<HTMLSpanElement>();
  const reduce = useReducedMotion();
  // each digit's place from the right: the last digit settles first
  const chars = useMemo(() => {
    let n = value.replace(/\D/g, "").length;
    return value.split("").map((c) => ({ c, order: /\d/.test(c) ? --n : -1 }));
  }, [value]);
  return (
    <span ref={ref} className={`inline-flex overflow-hidden leading-none [font-variant-numeric:lining-nums_tabular-nums] ${className}`} aria-label={value}>
      {chars.map(({ c, order }, i) => {
        if (order < 0)
          return (
            <span key={i} aria-hidden>
              {c}
            </span>
          );
        const d = Number(c);
        const on = inView || reduce;
        return (
          <span key={i} aria-hidden className="relative inline-block h-[1em] w-[0.56em] overflow-hidden text-center">
            <span
              className="absolute inset-x-0 top-0 flex flex-col"
              style={{
                transform: `translateY(${on ? -d * 10 : 0}%)`,
                transition: reduce ? "none" : `transform 1400ms cubic-bezier(0.16,1,0.3,1) ${order * 40}ms`,
              }}
            >
              {Array.from({ length: 10 }, (_, k) => (
                <span key={k} className="h-[1em] leading-none">
                  {k}
                </span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

export function Stat({ label, value, note, live, pending }: { label: string; value: string | null; note?: ReactNode; live?: boolean; pending?: string }) {
  return (
    <div className="flex flex-col gap-3" data-swarm="COUNTING [LEDGER]">
      <div className="flex items-center gap-2">
        {live && <Dot tone="live" ping />}
        <Label>{label}</Label>
      </div>
      {value === null ? (
        <div className="h-[46px] w-28 animate-pulse rounded-[2px] bg-slate-2" />
      ) : pending ? (
        <div className="font-display text-[30px] italic leading-[1.1] text-marble-3 sm:text-[34px]">{pending}</div>
      ) : (
        <div className="font-display text-[52px] font-semibold leading-none text-marble sm:text-[64px]">
          <Odometer value={value} />
        </div>
      )}
      {note && <div className="text-[13.5px] leading-snug text-marble-3">{note}</div>}
    </div>
  );
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(t);
  }, [done]);
  return (
    <button
      type="button"
      onClick={() => navigator.clipboard?.writeText(text).then(() => setDone(true), () => {})}
      className="inline-flex h-7 items-center gap-1.5 rounded-[2px] px-2 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:bg-white/5 hover:text-marble"
      aria-label={done ? "Copied" : label}
    >
      {done ? <Check className="size-3.5 text-verdigris" strokeWidth={2} /> : <Copy className="size-3.5" strokeWidth={1.75} />}
      {done ? "Copied" : label}
    </button>
  );
}

export function Code({ code, file, lang = "", className = "" }: { code: string; file?: string; lang?: string; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-[4px] border border-seam bg-basalt ${className}`} data-swarm="COMPILING [SAMPLE]">
      <div className="flex h-10 items-center justify-between border-b border-seam pl-4 pr-1.5">
        <span className="flex items-center gap-3 font-mono text-[11.5px] text-marble-3">
          <span className="flex gap-1.5" aria-hidden>
            <span className="size-2 rounded-full bg-seam-2" />
            <span className="size-2 rounded-full bg-seam-2" />
            <span className="size-2 rounded-full bg-seam-2" />
          </span>
          {file}
          {lang && <span className="text-marble-3/70">· {lang}</span>}
        </span>
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-[1.7] text-marble-2 [tab-size:2]">
        <code>{highlight(code)}</code>
      </pre>
    </div>
  );
}

/** Tiny highlighter: strings bronze, comments dim, numbers ember. Enough for samples. */
function highlight(src: string) {
  const out: ReactNode[] = [];
  const re = /(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(src.slice(last, m.index));
    if (m[1]) out.push(<span key={k++} className="text-marble-3/80 italic">{m[1]}</span>);
    else if (m[2]) out.push(<span key={k++} className="text-bronze">{m[2]}</span>);
    else out.push(<span key={k++} className="text-aqua">{m[3]}</span>);
    last = m.index + m[0].length;
  }
  out.push(src.slice(last));
  return out;
}

/** Sparks rising from below: a handful of CSS-animated dots, paused when reduced motion is on. */
export function Embers({ count = 18, className = "" }: { count?: number; className?: string }) {
  const sparks = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        left: `${(i * 53.7) % 100}%`,
        delay: `${((i * 7.3) % 9).toFixed(2)}s`,
        dur: `${7 + ((i * 3.1) % 6)}s`,
        size: i % 5 === 0 ? 3 : 2,
        drift: `${((i % 7) - 3) * 9}px`,
      })),
    [count],
  );
  return (
    <div aria-hidden className={`pointer-events-none absolute inset-0 overflow-hidden ${className}`}>
      {sparks.map((s, i) => (
        <span
          key={i}
          className="absolute bottom-0 rounded-full bg-flame opacity-0 motion-safe:animate-[rise_var(--d)_linear_infinite]"
          style={{ left: s.left, width: s.size, height: s.size, animationDelay: s.delay, "--d": s.dur, "--drift": s.drift, boxShadow: "0 0 6px 1px rgb(235 122 66 / 0.6)" } as React.CSSProperties}
        />
      ))}
    </div>
  );
}

export function Section({ id, children, className = "", band }: { id?: string; children: ReactNode; className?: string; band?: boolean }) {
  return (
    <section id={id} className={`relative scroll-mt-16 py-[88px] lg:py-[128px] ${band ? "bg-basalt" : ""} ${className}`}>
      {children}
    </section>
  );
}

export const short = (a: string, n = 4) => (a.length > 2 * n + 2 ? `${a.slice(0, n + 2)}…${a.slice(-n)}` : a);

/** Live Elysium block number; the digits flash each time a new block lands. */
export function BlockTicker({ className = "" }: { className?: string }) {
  const block = useElysiumBlock();
  return (
    <span className={`inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3 ${className}`}>
      <Dot tone={block ? "live" : "soon"} ping={Boolean(block)} />
      Elysium block
      <span key={block ?? 0} className="text-marble tabular-nums motion-safe:animate-[tick-flash_900ms_ease-out]">
        {block ? `#${block.toLocaleString("en-US")}` : "…"}
      </span>
    </span>
  );
}
