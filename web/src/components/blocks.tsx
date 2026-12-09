import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Minus, Plus } from "lucide-react";
import { api, usd, type Model } from "../lib/api";
import { BRAND } from "../lib/brand";
import { API_URL, LEDGER_PUBLIC } from "../lib/config";
import { CLASS_LABEL, KIND_LABEL, MODEL_META, useGpus, useModels, usePricing, useStats, useTiers, useX402 } from "../lib/data";
import { toRoman } from "../lib/motion";
import { Button, Chip, Dot, Label, Stat, short } from "./ui";

/* ------------------------------------------------------------------ price ticker */

export function PriceTicker() {
  const models = useModels();
  const pricing = usePricing();
  const items = useMemo(() => {
    const from = new Map(pricing.data?.examples.map((e) => [e.model, e.fromUsd]) ?? []);
    return (models.data ?? []).map((m) => ({ id: m.id, title: m.title, kind: KIND_LABEL[m.kind], price: from.get(m.id), unit: MODEL_META[m.id]?.unit ?? "" }));
  }, [models.data, pricing.data]);
  if (!items.length) return <div className="h-12 border-y border-seam" />;
  const row = (hidden?: boolean) => (
    <div className="flex shrink-0 items-center" aria-hidden={hidden}>
      {items.map((it) => (
        <span key={it.id} className="flex items-center gap-3 px-7 font-mono text-[12px] uppercase tracking-[0.12em]">
          <span className="text-bronze">·</span>
          <span className="text-marble-2">{it.title}</span>
          <span className="text-marble-3">{it.kind}</span>
          <span className="text-aqua">{it.id === "wan-video-small" ? "$0.030/s" : usd(it.price)}</span>
          <span className="text-marble-3 normal-case tracking-normal">{it.id === "wan-video-small" ? "" : it.unit}</span>
        </span>
      ))}
    </div>
  );
  return (
    <div data-swarm="STREAMING [PRETIA]" className="group relative flex h-12 items-center overflow-hidden border-y border-seam bg-basalt [mask-image:linear-gradient(90deg,transparent,#000_8%,#000_92%,transparent)]">
      <div className="flex w-max motion-safe:animate-[marquee_70s_linear_infinite] group-hover:[animation-play-state:paused]">
        {row()}
        {row(true)}
        {row(true)}
        {row(true)}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ live quote */

const DEMO_PROMPT = "a bronze legionary helmet on black velvet, studio light";

export function QuoteDemo() {
  const models = useModels();
  const pricing = usePricing();
  const [id, setId] = useState("flux-schnell");
  const [size, setSize] = useState(1024);
  const [seconds, setSeconds] = useState(5);
  const [chars, setChars] = useState(1200);
  const [quote, setQuote] = useState<{ priceUsd: string; freeEligible: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const bonus = (pricing.data?.tokenPaymentBonusBps ?? 2500) / 10_000;

  const input = useMemo(() => {
    switch (id) {
      case "flux-schnell":
        return { prompt: DEMO_PROMPT, width: size, height: size };
      case "z-image-turbo":
        return { prompt: DEMO_PROMPT, aspect: "1:1" };
      case "wan-video-small":
        return { prompt: DEMO_PROMPT, seconds, aspect: "16:9" };
      case "trellis-3d":
        return { imageUrl: "https://example.com/helmet.png" };
      default:
        return { text: "x".repeat(chars) };
    }
  }, [id, size, seconds, chars]);

  useEffect(() => {
    let live = true;
    setErr(null);
    const t = setTimeout(() => {
      api
        .quote(id, input)
        .then((q) => live && setQuote(q))
        .catch((e: Error) => live && setErr(e.message));
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, input]);

  const price = quote ? Number(quote.priceUsd) : null;
  const list = models.data ?? [];

  return (
    <div className="card grid overflow-hidden lg:grid-cols-[1.15fr_1fr]" data-reveal data-swarm="WEIGHING [PRETIUM]">
      <div className="flex flex-col gap-6 p-6 sm:p-8">
        <div className="flex items-center justify-between">
          <Label>Live quote · POST /v1/quote</Label>
          <Chip tone={err ? "error" : "live"}>{err ? "offline" : "live"}</Chip>
        </div>
        <div role="tablist" aria-label="Model" className="flex flex-wrap gap-2">
          {list.map((m) => (
            <button
              key={m.id}
              role="tab"
              aria-selected={id === m.id}
              onClick={() => setId(m.id)}
              className={`h-9 rounded-[2px] border px-3 text-[13.5px] transition-colors ${id === m.id ? "border-aqua/70 bg-aqua/10 text-marble" : "border-seam text-marble-2 hover:border-seam-2 hover:text-marble"}`}
            >
              {m.title}
            </button>
          ))}
        </div>
        <div className="min-h-[92px]">
          {id === "flux-schnell" && (
            <Stepper label="Image size" value={`${size} × ${size}`} note={size * size > 1024 * 1024 ? "Above 1 MP: higher tier price" : "Up to 1 MP"} onMinus={() => setSize((s) => Math.max(512, s - 256))} onPlus={() => setSize((s) => Math.min(1536, s + 256))} />
          )}
          {id === "wan-video-small" && <Stepper label="Video length" value={`${seconds} s`} note="2 to 5 seconds, 480p" onMinus={() => setSeconds((s) => Math.max(2, s - 1))} onPlus={() => setSeconds((s) => Math.min(5, s + 1))} />}
          {id === "chatterbox-tts" && <Stepper label="Script length" value={`${chars.toLocaleString("en-US")} chars`} note="Billed per started 1,000 characters" onMinus={() => setChars((s) => Math.max(200, s - 400))} onPlus={() => setChars((s) => Math.min(5000, s + 400))} />}
          {(id === "z-image-turbo" || id === "trellis-3d") && (
            <div className="flex h-full flex-col gap-2">
              <Label>Input</Label>
              <p className="text-[14.5px] text-marble-2">{id === "trellis-3d" ? "One image URL in, a textured GLB mesh out. One flat price." : "Any prompt, any of five aspect ratios. One flat price."}</p>
            </div>
          )}
        </div>
        <p className="font-mono text-[12px] leading-relaxed text-marble-3">{MODEL_META[id]?.price}</p>
      </div>
      <div className="relative flex flex-col justify-between gap-8 border-t border-seam bg-basalt p-6 sm:p-8 lg:border-l lg:border-t-0">
        <div className="flex flex-col gap-2">
          <Label>You pay</Label>
          <div className="font-display text-[64px] font-semibold leading-none text-marble sm:text-[76px]" aria-live="polite">
            {price === null ? <span className="text-marble-3">—</span> : usd(price, 3)}
          </div>
          <span className="font-mono text-[12px] text-marble-3">quoted before it runs · refunded if it fails</span>
        </div>
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[2px] border border-seam bg-seam">
          <div className="bg-basalt p-4">
            <dt className="label">Paid in ${BRAND.ticker}</dt>
            <dd className="mt-2 font-mono text-[15px] text-aqua">{price === null ? "—" : usd(price / (1 + bonus), 4)}</dd>
            <dd className="mt-1 text-[12.5px] text-marble-3">+{Math.round(bonus * 100)}% credit</dd>
          </div>
          <div className="bg-basalt p-4">
            <dt className="label">Holders</dt>
            <dd className="mt-2 font-mono text-[15px] text-verdigris">{quote?.freeEligible ? "Free daily" : "Paid"}</dd>
            <dd className="mt-1 text-[12.5px] text-marble-3">{quote?.freeEligible ? "within the tier allowance" : "not in free allowance"}</dd>
          </div>
        </dl>
        <Button to={`/app?model=${id}`} arrow className="w-full">
          Forge it
        </Button>
      </div>
    </div>
  );
}

function Stepper({ label, value, note, onMinus, onPlus }: { label: string; value: string; note: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Label>{label}</Label>
      <div className="flex items-center gap-3">
        <button type="button" onClick={onMinus} aria-label={`Less ${label.toLowerCase()}`} className="inline-flex size-10 items-center justify-center rounded-[2px] border border-seam text-marble-2 transition-colors hover:border-seam-2 hover:text-marble">
          <Minus className="size-4" strokeWidth={1.5} />
        </button>
        <span className="min-w-[150px] text-center font-mono text-[18px] text-marble">{value}</span>
        <button type="button" onClick={onPlus} aria-label={`More ${label.toLowerCase()}`} className="inline-flex size-10 items-center justify-center rounded-[2px] border border-seam text-marble-2 transition-colors hover:border-seam-2 hover:text-marble">
          <Plus className="size-4" strokeWidth={1.5} />
        </button>
      </div>
      <span className="text-[13px] text-marble-3">{note}</span>
    </div>
  );
}

/* ------------------------------------------------------------------ models */

export function ModelRows({ models, compact }: { models: Model[] | undefined; compact?: boolean }) {
  if (!models)
    return (
      <div className="flex flex-col gap-px">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="h-20 animate-pulse bg-slate" />
        ))}
      </div>
    );
  return (
    <ul className="divide-y divide-seam border-y border-seam" data-swarm="FORGING [MODELS]">
      {models.map((m, i) => {
        const meta = MODEL_META[m.id];
        return (
          <li key={m.id} data-reveal style={{ "--i": i } as React.CSSProperties}>
            <Link to={`/app?model=${m.id}`} className="group grid grid-cols-[auto_1fr_auto] items-start gap-x-5 gap-y-2 py-6 transition-colors hover:bg-white/[0.015] sm:grid-cols-[48px_1.1fr_1.6fr_auto] sm:items-center sm:px-3">
              <span className="font-inscription text-[13px] text-bronze">{toRoman(i + 1)}</span>
              <div className="flex flex-col gap-1.5">
                <span className="text-[17px] font-medium text-marble">{m.title}</span>
                <span className="flex flex-wrap items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">
                  {KIND_LABEL[m.kind]} · {m.license}
                  {m.freeForHolders && <span className="text-verdigris">· free for holders</span>}
                </span>
              </div>
              <p className={`col-span-3 text-[14.5px] leading-relaxed text-marble-2 sm:col-span-1 ${compact ? "hidden md:block" : ""}`}>{meta?.blurb}</p>
              <div className="col-start-3 row-start-1 flex flex-col items-end gap-1 sm:col-start-auto sm:row-start-auto">
                <span className="font-mono text-[15px] text-marble">{meta?.price.split(" ")[0]}</span>
                <span className="font-mono text-[11px] text-marble-3">{meta?.unit}</span>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ GPUs */

export function GpuTable() {
  const gpus = useGpus();
  const open = gpus.data?.open;
  return (
    <div className="overflow-x-auto rounded-[4px] border border-seam" data-reveal data-swarm="TALLYING [GPUS]">
      <table className="w-full min-w-[620px] border-collapse text-left">
        <thead>
          <tr className="bg-slate-2">
            {["GPU", "VRAM", "Class", "Per hour", "Status"].map((h, i) => (
              <th key={h} scope="col" className={`label px-5 py-3.5 font-normal ${i >= 1 && i <= 3 ? "text-right" : ""} ${i === 2 ? "!text-left" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(gpus.data?.gpus ?? Array.from({ length: 9 }, () => null)).map((g, i) => (
            <tr key={g?.id ?? i} className="border-t border-seam transition-colors hover:bg-white/[0.015]">
              {g ? (
                <>
                  <td className="px-5 py-4">
                    <span className="flex items-center gap-3">
                      <GpuGlyph cls={g.class} />
                      <span className="text-[15px] text-marble">{g.title}</span>
                    </span>
                  </td>
                  <td className="num px-5 py-4 text-right text-[14px] text-marble-2">{g.vramGb} GB</td>
                  <td className="px-5 py-4 text-[14px] text-marble-2">{CLASS_LABEL[g.class] ?? g.class}</td>
                  <td className="num px-5 py-4 text-right text-[15px] text-marble">${g.priceUsdHr}</td>
                  <td className="px-5 py-4">{open ? <Chip tone="live">Available</Chip> : <Chip tone="soon">Opens at launch</Chip>}</td>
                </>
              ) : (
                <td colSpan={5} className="px-5 py-4">
                  <div className="h-5 animate-pulse rounded-[2px] bg-slate-2" />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Stacked bars showing the GPU class: one bar for consumer, up to four for frontier. */
function GpuGlyph({ cls }: { cls: string }) {
  const n = { consumer: 1, pro: 2, datacenter: 3, top: 4 }[cls] ?? 1;
  return (
    <span aria-hidden className="flex h-4 items-end gap-[2px]">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className={`w-[3px] ${i < n ? "bg-bronze" : "bg-seam-2"}`} style={{ height: `${6 + i * 3}px` }} />
      ))}
    </span>
  );
}

/* ------------------------------------------------------------------ x402 */

const X402_STEPS = [
  { t: "Ask", d: "POST the job. No key, no account. The forge answers 402 with the exact USDC price and the networks it accepts.", c: "402 Payment Required" },
  { t: "Sign", d: "The agent signs a USDC authorization for that price only. A signature, not a transaction: the agent needs no gas.", c: "EIP-3009 · EIP-2612" },
  { t: "Settle", d: "Our relayer submits it on HyperEVM or Elysium and pays the gas. The hash is stored before broadcast, so it is never paid twice.", c: "X-PAYMENT" },
  { t: "Deliver", d: "The job runs as the paying wallet. Poll the job URL for the files. A failed job is refunded as credit to that wallet.", c: "202 Accepted" },
];

export function X402Flow() {
  const x = useX402();
  const nets = x.data?.networks ?? [];
  return (
    <div className="flex flex-col gap-8">
      <ol className="grid gap-px overflow-hidden rounded-[4px] border border-seam bg-seam sm:grid-cols-2 lg:grid-cols-4" data-swarm="PAYING [HTTP 402]">
        {X402_STEPS.map((s, i) => (
          <li key={s.t} className="flex flex-col gap-3 bg-slate p-6" data-reveal style={{ "--i": i } as React.CSSProperties}>
            <span className="flex items-center justify-between">
              <span className="font-inscription text-[13px] text-bronze">{toRoman(i + 1)}</span>
              <span className="font-mono text-[11px] text-marble-3">{s.c}</span>
            </span>
            <span className="font-display text-[26px] leading-none text-marble">{s.t}</span>
            <p className="text-[14px] leading-relaxed text-marble-2">{s.d}</p>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        {nets.length ? (
          nets.map((n) => (
            <Chip key={n.network} tone={n.paused ? "soon" : "live"}>
              {n.name} · {n.scheme} · USDC {short(n.asset)}
            </Chip>
          ))
        ) : (
          <Chip tone="soon">Checking networks</Chip>
        )}
        {x.data?.payTo && <Chip>Treasury {short(x.data.payTo)}</Chip>}
      </div>
    </div>
  );
}

export const X402_SAMPLE = `// 1. Ask: no key needed. The forge answers 402 with its terms.
const body = JSON.stringify({ model: "flux-schnell", input: { prompt: "a bronze helmet" } });
const ask = await fetch("${API_URL}/x402/generate", { method: "POST", body,
  headers: { "content-type": "application/json" } });
const { accepts } = await ask.json();        // HyperEVM (exact) + Elysium (permit)

// 2. Sign: a USDC authorization for this price only. No gas.
const req = accepts.find((a) => a.network === "eip155:999");
const payment = await signX402(wallet, req);  // see skill.md for the full helper

// 3. Pay and run
const job = await fetch("${API_URL}/x402/generate", { method: "POST", body,
  headers: { "content-type": "application/json", "x-payment": payment } });
const { poll } = await job.json();           // GET poll until status is "done"`;

/* ------------------------------------------------------------------ tiers */

const RANKS = ["Plebs", "Civis", "Eques", "Senator"];

export function TierTable() {
  const t = useTiers();
  const tiers = t.data?.tiers;
  const rows: { k: string; f: (p: NonNullable<typeof tiers>[number]) => ReactNode }[] = [
    { k: "Hold at least", f: (x) => (x.usd ? <span className="num">${x.usd.toLocaleString("en-US")}</span> : <span className="text-marble-3">—</span>) },
    { k: `In $${BRAND.ticker}`, f: (x) => (x.usd === 0 ? <span className="text-marble-3">—</span> : x.tokens ? <span className="num">{Number(x.tokens).toLocaleString("en-US")}</span> : <span className="text-marble-3">set at launch</span>) },
    { k: "Free output / day", f: (x) => (Number(x.perks.freeDailyUsd) ? <span className="num text-verdigris">{usd(x.perks.freeDailyUsd, 2)}</span> : <span className="text-marble-3">—</span>) },
    { k: "Requests / min", f: (x) => <span className="num">{x.perks.requestsPerMinute}</span> },
    { k: "Jobs at once", f: (x) => <span className="num">{x.perks.concurrentJobs}</span> },
    { k: "Priority queue", f: (x) => (x.perks.priority ? <span className="text-aqua">Yes</span> : <span className="text-marble-3">—</span>) },
    { k: "GPU classes", f: (x) => <span className="text-[13px]">{x.perks.gpuClasses.map((c) => CLASS_LABEL[c] ?? c).join(" · ")}</span> },
    { k: "Early access", f: (x) => (x.perks.earlyAccess ? <span className="text-aqua">Yes</span> : <span className="text-marble-3">—</span>) },
  ];
  return (
    <div className="flex flex-col gap-4">
      {/* phones: one card per rank */}
      <ul className="flex flex-col gap-3 md:hidden">
        {(tiers ?? []).map((x, i) => (
          <li key={x.id} className={`rounded-[4px] border p-5 ${i === 2 ? "border-aqua/40 bg-aqua/[0.04]" : "border-seam bg-slate"}`}>
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <span className="flex flex-col gap-1">
                <span className="font-inscription text-[11px] font-semibold tracking-[0.2em] text-bronze">{RANKS[i]}</span>
                <span className="font-display text-[28px] font-semibold leading-none text-marble">{x.title}</span>
              </span>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              {rows.map((r) => (
                <div key={r.k} className="flex flex-col gap-1">
                  <dt className="label text-[10.5px]">{r.k}</dt>
                  <dd className="text-[14px] text-marble-2">{r.f(x)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto rounded-[4px] border border-seam md:block" data-reveal data-swarm="RANKING [ORDINES]">
        <table className="w-full min-w-[680px] border-collapse text-left">
          <thead>
            <tr>
              <th scope="col" className="w-[24%] bg-slate-2 px-5 py-4" />
              {(tiers ?? []).map((x, i) => (
                <th key={x.id} scope="col" className={`px-5 py-4 align-bottom ${i === 2 ? "bg-aqua/[0.07]" : "bg-slate-2"}`}>
                  <span className="flex flex-col gap-1.5">
                    <span className="font-inscription text-[11px] font-semibold tracking-[0.2em] text-bronze">{RANKS[i] ?? ""}</span>
                    <span className="font-display text-[26px] font-semibold leading-none text-marble">{x.title}</span>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {tiers
              ? rows.map((r) => (
                  <tr key={r.k} className="border-t border-seam">
                    <th scope="row" className="label px-5 py-3.5 font-normal">
                      {r.k}
                    </th>
                    {tiers.map((x, i) => (
                      <td key={x.id} className={`px-5 py-3.5 text-[14.5px] text-marble-2 ${i === 2 ? "bg-aqua/[0.04]" : ""}`}>
                        {r.f(x)}
                      </td>
                    ))}
                  </tr>
                ))
              : Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} className="border-t border-seam">
                    <td colSpan={5} className="px-5 py-4">
                      <div className="h-4 animate-pulse rounded-[2px] bg-slate-2" />
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {t.data && <p className="text-[13px] leading-relaxed text-marble-3">Tier basis: {t.data.basis}. Staked tokens count toward your tier.</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ ledger */

/** The counters while they are held back: what will be counted, nothing made up. */
function LedgerHeld({ full }: { full?: boolean }) {
  const soon = "Opens at launch";
  return (
    <div className="flex flex-col gap-10">
      <div className="grid grid-cols-2 gap-x-6 gap-y-12 lg:grid-cols-4">
        <Stat label="Outputs forged" value="" pending={soon} note="Every image, clip, mesh and voice since the forge was lit." />
        <Stat label="Paid by users" value="" pending={soon} note="USDC and credit spent on outputs, at list price." />
        <Stat label={`$${BRAND.ticker} burned`} value="" pending={soon} note="Burned hourly behind used credits, plus buybacks." />
        <Stat label="Jobs sealed onchain" value="" pending={soon} note="Hourly Merkle roots of billed jobs on Elysium." />
        {full && (
          <>
            <Stat label="GPU hours rented" value="" pending={soon} note="Hourly machines started through the forge." />
            <Stat label="Wallets" value="" pending={soon} note="Distinct wallets that have signed in or paid." />
          </>
        )}
      </div>
      <p className="max-w-[70ch] text-[14.5px] leading-relaxed text-marble-3">
        The forge is in early access. Counters go public with the ${BRAND.ticker} launch, when receipts start being sealed onchain every hour. The wallets that
        take payments are already listed below for anyone to check.
      </p>
    </div>
  );
}

export function LedgerStats({ full }: { full?: boolean }) {
  if (!LEDGER_PUBLIC) return <LedgerHeld full={full} />;
  return <LedgerLive full={full} />;
}

function LedgerLive({ full }: { full?: boolean }) {
  const s = useStats();
  const d = s.data;
  const tokenLive = Boolean(d?.chain.contracts.token);
  const v = (x: string | number | undefined) => (d ? String(x) : null);
  return (
    <div className="flex flex-col gap-12">
      <div className="grid grid-cols-2 gap-x-6 gap-y-12 lg:grid-cols-4">
        <Stat live label="Outputs forged" value={v(d?.outputs.total.toLocaleString("en-US"))} note="Every image, clip, mesh and voice since the forge was lit." />
        <Stat label="Last 24 hours" value={v(d?.outputs.last24h.toLocaleString("en-US"))} note="Jobs finished in the last day." />
        <Stat label="Paid by users" value={d ? `$${Number(d.outputs.paidUsd).toFixed(2)}` : null} note="USDC and credit spent on outputs, at list price." />
        <Stat label="Wallets" value={v(d?.wallets.toLocaleString("en-US"))} note="Distinct wallets that have signed in or paid." />
        {full && (
          <>
            <Stat label="GPU hours rented" value={d ? d.gpuRental.hours : null} pending={d && !d.gpuRental.machines && Number(d.gpuRental.hours) === 0 ? "Opens at launch" : undefined} note="Hourly machines started through the forge." />
            <Stat label={`$${BRAND.ticker} burned`} value={d ? Number(d.burned.tokens).toLocaleString("en-US") : null} pending={d && !tokenLive ? "Starts at launch" : undefined} note="Burned hourly behind used credits, plus buybacks." />
            <Stat label="Jobs sealed onchain" value={d ? d.receipts.jobsSealed.toLocaleString("en-US") : null} pending={d && !d.chain.contracts.receipts ? "Starts at launch" : undefined} note="Hourly Merkle roots of billed jobs on Elysium." />
            <Stat label="Free outputs" value={v(d?.outputs.free.toLocaleString("en-US"))} note="Outputs paid for by holder tiers." />
          </>
        )}
      </div>
      {d && <ModelBars byModel={d.outputs.byModel} />}
      {s.isError && <p className="text-[14px] text-cinnabar">The ledger could not be reached. It refreshes every 30 seconds.</p>}
      {d && <p className="font-mono text-[11.5px] uppercase tracking-[0.12em] text-marble-3">Read from {API_URL.replace("https://", "")}/v1/stats · {new Date(d.generatedAt).toUTCString().replace("GMT", "UTC")}</p>}
    </div>
  );
}

function ModelBars({ byModel }: { byModel: Record<string, number> }) {
  const models = useModels();
  const title = (id: string) => models.data?.find((m) => m.id === id)?.title ?? id;
  const entries = Object.entries(byModel).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  if (!entries.length) return null;
  return (
    <div className="flex flex-col gap-4" data-reveal>
      <Label>Outputs by model</Label>
      <ul className="flex flex-col gap-2.5">
        {entries.map(([id, n]) => (
          <li key={id} className="grid grid-cols-[minmax(120px,190px)_1fr_48px] items-center gap-4">
            <span className="truncate text-[14px] text-marble-2">{title(id)}</span>
            <span className="relative h-2 bg-slate-2">
              <span className="absolute inset-y-0 left-0 bg-gradient-to-r from-aqua-deep to-aqua" style={{ width: `${(n / max) * 100}%` }} />
            </span>
            <span className="num text-right text-[13.5px] text-marble">{n}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ roadmap */

export const ROAD: { n: number; title: string; status: "live" | "soon" | "planned"; when: string; items: string[] }[] = [
  {
    n: 1,
    title: "The forge is lit",
    status: "live",
    when: "Live now",
    items: ["Five open models: image, video, 3D and voice", "Wallet sign-in, API keys with daily caps, MCP server", "x402 pay-per-request in USDC on HyperEVM and Elysium", "Public ledger of outputs and spend"],
  },
  {
    n: 2,
    title: `$${BRAND.ticker} strikes on Montra`,
    status: "live",
    when: "Live now",
    items: [`Fair launch of $${BRAND.ticker} on Montra`, `Pay in $${BRAND.ticker} for +25% credit`, "Hourly burn of tokens behind used credit", "Holder tiers: free daily output, priority, higher limits"],
  },
  {
    n: 3,
    title: "The GPU halls open",
    status: "live",
    when: "Live now",
    items: ["Hourly machines from RTX 3090 to B200", "PyTorch image with Jupyter and SSH", "Billed by the minute from your credit"],
  },
  {
    n: 4,
    title: "Staking, burns and seals",
    status: "live",
    when: "Live now",
    items: ["Stake for extra compute credit", "Buyback and burn from the treasury", "Hourly onchain receipts for every billed job", "Holder payouts in HYPE from the treasury"],
  },
  {
    n: 5,
    title: "More furnaces",
    status: "planned",
    when: "Later",
    items: ["More open models and longer video", "Larger GPU classes as demand shows on the ledger", "Public ledger counters", "External audit of the contracts"],
  },
];

export function RoadList() {
  const tone = { live: "live", soon: "soon", planned: "planned" } as const;
  return (
    <ol className="relative flex flex-col" data-swarm="MARKING [VIA]">
      <span aria-hidden className="absolute bottom-6 left-[19px] top-6 w-px bg-gradient-to-b from-verdigris/60 via-seam-2 to-transparent sm:left-[23px]" />
      {ROAD.map((r, i) => (
        <li key={r.n} className="relative grid grid-cols-[40px_1fr] gap-5 pb-12 last:pb-0 sm:grid-cols-[48px_1fr] sm:gap-8" data-reveal style={{ "--i": i } as React.CSSProperties}>
          <span className={`relative z-10 flex size-10 items-center justify-center rounded-full border bg-obsidian font-inscription text-[13px] sm:size-12 ${r.status === "live" ? "border-verdigris/70 text-verdigris" : r.status === "soon" ? "border-ochre/60 text-ochre" : "border-seam-2 text-marble-3"}`}>
            {toRoman(r.n)}
          </span>
          <div className="flex flex-col gap-4 pt-1.5 sm:pt-2.5">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-display text-[28px] leading-none text-marble sm:text-[32px]">{r.title}</h3>
              <Chip tone={tone[r.status]} ping={r.status === "live"}>
                {r.when}
              </Chip>
            </div>
            <ul className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
              {r.items.map((it) => (
                <li key={it} className="flex gap-3 text-[14.5px] leading-relaxed text-marble-2">
                  <span className="mt-[9px] size-1 shrink-0 bg-bronze" />
                  {it}
                </li>
              ))}
            </ul>
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ------------------------------------------------------------------ FAQ */

export function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <ul className="border-t border-seam" data-swarm="ANSWERING [QUAESTIONES]">
      {items.map((it, i) => {
        const on = open === i;
        return (
          <li key={it.q} className="border-b border-seam">
            <h3>
              <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : i)} className="flex w-full items-center justify-between gap-6 py-5 text-left text-[17px] text-marble transition-colors hover:text-aqua-hot">
                <span className="flex items-baseline gap-4">
                  <span className="font-mono text-[11px] text-bronze">{String(i + 1).padStart(2, "0")}</span>
                  {it.q}
                </span>
                <ChevronDown className={`size-4 shrink-0 text-marble-3 transition-transform duration-300 ${on ? "rotate-180" : ""}`} strokeWidth={1.5} />
              </button>
            </h3>
            <div className="grid transition-[grid-template-rows] duration-300 ease-[var(--ease-panel)]" style={{ gridTemplateRows: on ? "1fr" : "0fr" }}>
              <div className="overflow-hidden">
                <div className="max-w-[68ch] pb-6 pl-9 text-[15px] leading-relaxed text-marble-2">{it.a}</div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ comparison */

export const COMPARE: { k: string; them: string; us: string }[] = [
  { k: "Account", them: "Email, password, card on file, sometimes ID", us: "A wallet signature. No email, no card, no gas" },
  { k: "Billing", them: "Monthly plan or prepaid credits that expire", us: "Per output, quoted before it runs, to the micro-dollar" },
  { k: "Failed jobs", them: "Often billed, or a support ticket", us: "Refunded in full, automatically" },
  { k: "AI agents", them: "Need a human's card and an API key", us: "Pay per request in USDC with x402, no key needed" },
  { k: "Proof", them: "A private dashboard", us: "Hourly receipts onchain and a public ledger, from launch" },
  { k: "Perks for users", them: "None", us: `$${BRAND.ticker} ranks: free daily output, priority, bigger GPUs, extra compute credit` },
];

export function CompareTable() {
  return (
    <div className="overflow-hidden rounded-[4px] border border-seam" data-reveal data-swarm="JUDGING [RIVALS]">
      <div className="hidden grid-cols-[180px_1fr_1fr] bg-slate-2 sm:grid">
        <span className="label px-5 py-3.5" />
        <span className="label px-5 py-3.5">The usual AI cloud</span>
        <span className="label flex items-center gap-2 px-5 py-3.5 text-aqua">
          <Dot tone="ember" /> {BRAND.name}
        </span>
      </div>
      {COMPARE.map((r) => (
        <div key={r.k} className="grid border-t border-seam first:border-t-0 sm:grid-cols-[180px_1fr_1fr] sm:first:border-t">
          <span className="label px-5 pb-1 pt-4 sm:py-4">{r.k}</span>
          <span className="px-5 py-1 text-[14.5px] text-marble-3 line-through decoration-seam-2 sm:py-4 sm:no-underline">{r.them}</span>
          <span className="px-5 pb-4 pt-1 text-[14.5px] text-marble sm:bg-aqua/[0.03] sm:py-4">{r.us}</span>
        </div>
      ))}
    </div>
  );
}

export { Dot };
