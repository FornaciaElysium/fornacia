import type { ReactNode } from "react";
import { Embers } from "./ui";

/** Opening band for inner pages: inscription stamp, headline, lead, optional plate on the right. */
export function PageHero({ title, lead, children, aside }: { title: ReactNode; lead: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <section className="relative overflow-hidden border-b border-seam pt-16">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -bottom-[45%] left-[30%] h-[80%] w-[90%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(closest-side,rgb(35_127_153/0.22),transparent)]" />
      </div>
      <Embers count={10} className="opacity-50" />
      <div className={`wrap relative grid items-center gap-12 py-16 lg:py-24 ${aside ? "lg:grid-cols-12" : ""}`}>
        <div className={`flex flex-col gap-7 ${aside ? "lg:col-span-7" : "max-w-[880px]"}`}>
          <h1 className="display text-[46px] text-marble sm:text-[64px] lg:text-[72px]" data-swarm="INSCRIBING [HEADLINE]">
            <span className="inscribe block">{title}</span>
          </h1>
          <p className="max-w-[58ch] text-[17.5px] leading-[1.6] text-marble-2 sm:text-[19px]" data-swarm="WRITING [ARGUMENT]">{lead}</p>
          {children && (
            <div className="flex flex-col gap-7" data-swarm="STRIKING [CTA]">
              {children}
            </div>
          )}
        </div>
        {aside && (
          <div className="lg:col-span-5" data-swarm="CASTING [IMAGO]">
            {aside}
          </div>
        )}
      </div>
    </section>
  );
}

/** Problem → answer pair used on inner pages to keep the selling argument concrete. */
export function ProblemAnswer({ items }: { items: { problem: string; answer: string }[] }) {
  return (
    <div className="grid gap-px overflow-hidden rounded-[4px] border border-seam bg-seam md:grid-cols-2">
      <div className="hidden bg-slate-2 px-6 py-3.5 md:block">
        <span className="label">The problem</span>
      </div>
      <div className="hidden bg-slate-2 px-6 py-3.5 md:block">
        <span className="label text-aqua">What we do instead</span>
      </div>
      {items.map((it, i) => (
        <div key={it.problem} className="contents">
          <div className="bg-obsidian px-6 pb-2 pt-6 md:py-6" data-reveal style={{ "--i": i } as React.CSSProperties}>
            <span className="label mb-2 block md:hidden">The problem</span>
            <p className="text-[15px] leading-relaxed text-marble-3">{it.problem}</p>
          </div>
          <div className="bg-obsidian px-6 pb-6 pt-2 md:py-6 md:shadow-[inset_0_0_0_9999px_rgb(108_203_227/0.035)]" data-reveal style={{ "--i": i } as React.CSSProperties}>
            <span className="label mb-2 block text-aqua md:hidden">What we do instead</span>
            <p className="text-[15px] leading-relaxed text-marble">{it.answer}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
