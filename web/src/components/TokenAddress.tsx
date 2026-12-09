import { ArrowUpRight } from "lucide-react";
import { BRAND } from "../lib/brand";
import { FORN } from "../lib/config";
import { CopyButton, Dot } from "./ui";

const link =
  "inline-flex h-7 items-center gap-1 rounded-[2px] px-2 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:bg-white/5 hover:text-marble";

/** The one official token address, with copy and the places to check it. */
export function TokenAddress({ className = "" }: { className?: string }) {
  return (
    <div className={`flex flex-col gap-2 rounded-[4px] border border-seam bg-basalt/70 p-4 ${className}`} data-swarm-skip>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="label inline-flex items-center gap-2">
          <Dot tone="live" /> ${BRAND.ticker} contract · Elysium
        </span>
        <div className="flex flex-wrap items-center gap-1">
          <CopyButton text={FORN.address} label="Copy" />
          <a href={FORN.montra} target="_blank" rel="noreferrer" className={link}>
            Montra <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
          </a>
          <a href={FORN.explorer} target="_blank" rel="noreferrer" className={link}>
            Explorer <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
          </a>
        </div>
      </div>
      <code className="select-all break-all font-mono text-[13.5px] text-marble sm:text-[14.5px]">{FORN.address}</code>
      <p className="text-[12.5px] leading-relaxed text-marble-3">This is the only official address. Any other contract using the name is not ours.</p>
    </div>
  );
}
