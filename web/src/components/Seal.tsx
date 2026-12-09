import { useId } from "react";

interface Props {
  size?: number;
  legend?: string;
  /** Turn the legend ring slowly (one turn per 120 s). */
  turning?: boolean;
  /** Draw the outer ring in on first view. */
  className?: string;
  glow?: boolean;
}

const LEGEND = ["FORNACIA", "OFFICINA COMPUTI", "ELYSIUM", "MMXXVI"];
const SEP_UNITS = 2.4; // gap around each separator, in character widths

/**
 * Where each legend word sits on the ring, as a fraction of the circle (0 = bottom, clockwise).
 * Every word gets an arc in proportion to its length and the gaps are all equal, so words can
 * never collide at the seam; the first word is centred at the top.
 */
function layout(words: string[]) {
  const total = words.reduce((n, w) => n + w.length + SEP_UNITS, 0);
  let at = total / 2 - words[0].length / 2; // start of the first word, so that it centres at the top
  const items = words.map((w) => {
    const centre = (at + w.length / 2) / total;
    const dot = (at + w.length + SEP_UNITS / 2) / total;
    at += w.length + SEP_UNITS;
    return { w, centre: centre % 1, dot: dot % 1 };
  });
  return { items, total };
}

/**
 * The Fornacia seal, struck like a Roman coin: beaded rim, an inscribed legend spaced evenly
 * around the ring, a fine inner rule, and the mark on a dark field with a faint aqua glow.
 * Used for the token medallion and the sign-in card.
 */
export function Seal({ size = 240, turning = true, className = "", glow = true }: Props) {
  const id = useId().replace(/:/g, "");
  const R = 88; // legend baseline radius
  const { items } = layout(LEGEND);
  const ring = `M120,${120 + R} a${R},${R} 0 1,1 0,${-2 * R} a${R},${R} 0 1,1 0,${2 * R}`;
  const at = (f: number, rad: number) => {
    const a = Math.PI / 2 + f * 2 * Math.PI; // 0 = bottom, clockwise in screen space
    return { x: 120 + rad * Math.cos(a), y: 120 + rad * Math.sin(a) };
  };
  const beads = Array.from({ length: 72 }, (_, i) => at(i / 72, 109));
  return (
    <svg viewBox="0 0 240 240" width={size} height={size} className={className} aria-hidden>
      <defs>
        <path id={`ring-${id}`} d={ring} />
        <radialGradient id={`field-${id}`} cx="50%" cy="46%" r="52%">
          <stop offset="0%" stopColor="#6CCBE3" stopOpacity="0.22" />
          <stop offset="60%" stopColor="#155363" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#071619" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`bronze-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#E2C08E" />
          <stop offset="50%" stopColor="#C9A06A" />
          <stop offset="100%" stopColor="#7D6141" />
        </linearGradient>
      </defs>

      {/* rim: outer rule and a beaded border, as on a denarius */}
      <circle cx="120" cy="120" r="115" fill="#071619" stroke={`url(#bronze-${id})`} strokeWidth="1.1" />
      {beads.map((b, i) => (
        <circle key={i} cx={b.x.toFixed(2)} cy={b.y.toFixed(2)} r="1.05" fill="#7D6141" />
      ))}
      <circle cx="120" cy="120" r="103" fill="none" stroke={`url(#bronze-${id})`} strokeWidth="0.7" opacity="0.8" />

      {/* legend, every word on its own arc */}
      <g className={turning ? "origin-center motion-safe:animate-[spin-slow_160s_linear_infinite]" : ""} style={{ transformBox: "fill-box" }}>
        <circle cx="120" cy="120" r="115" fill="none" stroke="none" />
        {items.map((it) => (
          <text key={it.w} fill="#C9A06A" fontFamily="Cinzel, serif" fontSize="10.5" fontWeight="600" letterSpacing="2.2" textAnchor="middle">
            <textPath href={`#ring-${id}`} startOffset={`${(it.centre * 100).toFixed(3)}%`}>
              {it.w}
            </textPath>
          </text>
        ))}
        {items.map((it) => {
          const p = at(it.dot, R - 3.4);
          return <rect key={`d-${it.w}`} x={p.x - 1.5} y={p.y - 1.5} width="3" height="3" fill="#C9A06A" transform={`rotate(45 ${p.x} ${p.y})`} />;
        })}
      </g>

      {/* field */}
      <circle cx="120" cy="120" r="74" fill="#051114" stroke={`url(#bronze-${id})`} strokeWidth="0.9" />
      {glow && <circle cx="120" cy="120" r="73" fill={`url(#field-${id})`} className="motion-safe:animate-[breathe_5s_ease-in-out_infinite]" />}
      <circle cx="120" cy="120" r="69" fill="none" stroke="#7D6141" strokeWidth="0.5" strokeDasharray="0.8 2.6" opacity="0.8" />

      {/* the mark, struck in the centre */}
      <g transform="translate(94.4 84) scale(1.6)">
        <MarkPaths cut="#051114" />
      </g>
      <path d="M100,148.5 H140" stroke={`url(#bronze-${id})`} strokeWidth="0.6" opacity="0.7" />
      <text x="120" y="163" textAnchor="middle" fill="#E2C08E" fontFamily="Cinzel, serif" fontSize="11" fontWeight="600" letterSpacing="5">
        FORN
      </text>
    </svg>
  );
}

/**
 * The Fornacia mark: a GPU die whose body is a Roman furnace gate. Pins on both flanks,
 * a lintel slot, the arched mouth, and one ember inside. Flat, two colours, reads at 16 px.
 */
export function MarkPaths({ body = "#6CCBE3", ember = "#EB7A42", cut = "#051114" }: { body?: string; ember?: string; cut?: string }) {
  return (
    <>
      <path fillRule="evenodd" fill={body} d="M9,3 H23 L26,6 V29 H6 V6 Z M11.5,29 V18.5 A4.5,4.5 0 0 1 20.5,18.5 V29 Z" />
      <rect x="10" y="8" width="12" height="1.6" fill={cut} />
      <g fill={body}>
        <rect x="2" y="10" width="3" height="1.8" />
        <rect x="2" y="14.5" width="3" height="1.8" />
        <rect x="2" y="19" width="3" height="1.8" />
        <rect x="27" y="10" width="3" height="1.8" />
        <rect x="27" y="14.5" width="3" height="1.8" />
        <rect x="27" y="19" width="3" height="1.8" />
      </g>
      <path d="M16,20 L18.4,24.4 L16,28.6 L13.6,24.4Z" fill={ember} />
    </>
  );
}

/** Small mark for the nav and footer. */
export function Mark({ size = 26, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} className={className} aria-hidden>
      <MarkPaths />
    </svg>
  );
}
