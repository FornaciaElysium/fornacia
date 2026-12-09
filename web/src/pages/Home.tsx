import { FORN, LEDGER_PUBLIC } from "../lib/config";
import { TokenAddress } from "../components/TokenAddress";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Ban, FileCheck2, KeyRound, Receipt, RotateCcw, Scale } from "lucide-react";
import { BRAND } from "../lib/brand";
import { useModels, useStats } from "../lib/data";
import { toRoman, useVisible } from "../lib/motion";
import { Dither } from "../components/Dither";
import { Seal } from "../components/Seal";
import { BlockTicker, Button, Chip, Code, Embers, Heading, Label, Lead, Plate, Section } from "../components/ui";
import { CompareTable, Faq, GpuTable, LedgerStats, ModelRows, PriceTicker, QuoteDemo, RoadList, TierTable, X402Flow, X402_SAMPLE } from "../components/blocks";

/* ---------------------------------------------------------------- hero */

function Hero() {
  const models = useModels();
  const live = models.data?.filter((m) => m.available).length;
  return (
    <section className="relative overflow-hidden pt-16">
      {/* furnace light from below and the faint column grid */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute -bottom-[30%] left-1/2 h-[70%] w-[120%] -translate-x-1/2 rounded-[50%] bg-[radial-gradient(closest-side,rgb(108_203_227/0.16),rgb(21_83_99/0.08)_55%,transparent)] motion-safe:animate-[breathe_7s_var(--ease-in-out)_infinite_alternate]" />
        <div className="wrap-wide absolute inset-0 hidden grid-cols-12 gap-6 lg:grid">
          {Array.from({ length: 13 }, (_, i) => (
            <span key={i} className="col-span-1 border-l border-white/[0.022]" />
          ))}
        </div>
      </div>
      <Embers count={22} className="opacity-70" />

      <div className="wrap-wide relative grid items-center gap-12 pb-16 pt-14 lg:grid-cols-12 lg:gap-6 lg:pb-24 lg:pt-20">
        <div className="flex flex-col gap-8 lg:col-span-7 lg:pr-6">
          <div className="flex flex-wrap items-center gap-3">
            <span data-swarm="LIGHTING [FORNAX]">
              <Chip tone="live" ping>
                {live ? `${live} models live` : "Forge live"} · Elysium
              </Chip>
            </span>
            <span className="hidden sm:inline-flex" data-swarm="SYNCING [BLOCK]">
              <BlockTicker />
            </span>
          </div>
          <h1 className="display text-[52px] text-marble xs:text-[60px] sm:text-[76px] lg:text-[84px] xl:text-[96px]" data-swarm="INSCRIBING [HEADLINE]">
            <span className="inscribe block">Compute,</span>
            <span className="inscribe block [animation-delay:120ms]">
              <em>forged</em> on Elysium.
            </span>
          </h1>
          <span aria-hidden data-swarm="DRAWING [RULE]" className="rule-draw block h-px w-40 bg-gradient-to-r from-aqua to-transparent" />
          <p className="max-w-[54ch] text-[17.5px] leading-[1.6] text-marble-2 sm:text-[19px]" data-swarm="WRITING [PROMISE]">
            {BRAND.name} turns GPUs into a pay-per-output forge. Generate images, video, 3D and voice from <span className="text-marble">$0.010 an output</span>, let your agents pay their own way, and soon rent whole GPUs by the hour. No subscription. No card. Your wallet is the account.
          </p>
          <div className="flex flex-wrap items-center gap-3 self-start" data-swarm="STRIKING [CTA]">
            <Button to="/app" arrow>
              Open the Forge
            </Button>
            <Button to="/developers" kind="secondary">
              Read the API
            </Button>
          </div>
          <TokenAddress className="max-w-[560px]" />
          <ul className="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-seam pt-6 sm:grid-cols-4" data-swarm="COUNTING [TERMS]">
            {[
              ["From", "$0.010 / output"],
              ["Billing", "Per output"],
              ["Agents", "x402 · 2 chains"],
              ["If it fails", "Refunded"],
            ].map(([k, v]) => (
              <li key={k} className="flex flex-col gap-1">
                <span className="label">{k}</span>
                <span className="font-mono text-[13.5px] text-marble">{v}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="lg:col-span-5">
          <Plate
            className="mx-auto max-w-[520px]"
            caption={
              <>
                <span>Fig. I · Imago, forged on {BRAND.name}</span>
                <span className="hidden text-marble-3/80 sm:inline">FLUX.1 schnell</span>
              </>
            }
          >
            <Dither src="/art/bust2.webp" heat className="aspect-[4/5] w-full" focusY={0.4} label="A marble bust in profile, rendered as a field of dots, generated on Fornacia" />
            <span className="label pointer-events-none absolute left-4 top-4 hidden text-marble-3/80 lg:block">Move across the stone</span>
          </Plate>
        </div>
      </div>
      <PriceTicker />
      <Lifecycle />
    </section>
  );
}

/* ---------------------------------------------------------------- lifecycle band */

const CYCLE = ["Quote", "Sign", "Forge", "Deliver", "Seal", "Burn"];

function Lifecycle() {
  const row = (hidden?: boolean) => (
    <div className="flex shrink-0 items-center" aria-hidden={hidden}>
      {CYCLE.map((w) => (
        <span key={w} className="flex items-center">
          <span className="px-8 font-display text-[44px] font-medium italic leading-none text-marble sm:text-[56px]">{w}</span>
          <span className="text-[22px] text-aqua">✦</span>
        </span>
      ))}
    </div>
  );
  return (
    <div data-swarm="TURNING [CYCLE]" className="relative flex h-[92px] items-center overflow-hidden border-b border-seam sm:h-[112px]" aria-label="Quote, sign, forge, deliver, seal, burn">
      <div className="flex w-max motion-safe:animate-[marquee_36s_linear_infinite]">
        {row()}
        {row(true)}
        {row(true)}
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- I the toll */

const TOLLS = [
  { toll: "Monthly plans", pain: "You pay for a seat whether you make ten outputs or ten thousand.", fix: "Pay per output. A $0.010 image costs $0.010, and you see the price before it runs." },
  { toll: "Card, ID and region checks", pain: "A credit card, a form and a supported country before the first job.", fix: "A wallet is the account. One signature to sign in: no email, no card, no gas." },
  { toll: "Agents can't pay", pain: "An agent holds a wallet, not a credit card. Most APIs simply won't sell to it.", fix: "x402 built in. Agents pay USDC per request on HyperEVM or Elysium, with no key." },
  { toll: "Credits you can't read", pain: "Tokens, credits and rounding hide what a single output really cost you.", fix: "Every job carries its USD price to the micro-dollar. Failed jobs are refunded in full." },
  { toll: "Tokens with no work", pain: "Most compute tokens promise future utility and burn nothing today.", fix: `$${BRAND.ticker} buys real GPU work from day one, and spent tokens are burned every hour.` },
];

function Toll() {
  return (
    <Section id="toll">
      <div className="wrap grid gap-14 lg:grid-cols-12">
        <div className="flex flex-col gap-6 lg:col-span-5 lg:sticky lg:top-28 lg:self-start">
          <Heading>
            AI compute still charges a <em>toll</em> at the gate.
          </Heading>
          <Lead>Builders, artists and now autonomous agents want the same thing: run a model, get the file, pay for exactly that. The incumbents were built for something else, so everyone pays a toll before the work even starts.</Lead>
        </div>
        <ol className="flex flex-col lg:col-span-7">
          {TOLLS.map((t, i) => (
            <li key={t.toll} className="grid gap-4 border-t border-seam py-7 last:border-b sm:grid-cols-[56px_1fr_1fr] sm:gap-6" data-reveal style={{ "--i": i } as React.CSSProperties}>
              <span className="font-inscription text-[15px] text-bronze">{toRoman(i + 1)}</span>
              <div className="flex flex-col gap-2">
                <span className="flex items-center gap-2 text-[16px] font-medium text-marble">
                  <Ban className="size-3.5 text-cinnabar" strokeWidth={2} aria-hidden />
                  {t.toll}
                </span>
                <p className="text-[14.5px] leading-relaxed text-marble-3">{t.pain}</p>
              </div>
              <div className="flex flex-col gap-2 sm:border-l sm:border-seam sm:pl-6">
                <span className="label text-aqua">At the forge</span>
                <p className="text-[14.5px] leading-relaxed text-marble-2">{t.fix}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- II the forge */

const STRIKES = [
  { t: "Connect", d: "Sign in with your wallet. One signature, no gas, no email.", c: "SIWE · EIP-4361" },
  { t: "Quote", d: "See the exact price before anything runs. Nothing is billed at the end of the month.", c: "POST /v1/quote" },
  { t: "Forge", d: "The job runs on a GPU worker with an open model. Seconds for an image, under a minute for video.", c: "Serverless GPU workers" },
  { t: "Deliver", d: "Download the file, keep the job id, and watch it counted on the public ledger.", c: "PNG · MP4 · GLB · WAV" },
];

function Forge() {
  const [active, setActive] = useState(0);
  const [ref, visible] = useVisible<HTMLOListElement>();
  useEffect(() => {
    if (!visible) return;
    const t = setInterval(() => setActive((a) => (a + 1) % STRIKES.length), 2200);
    return () => clearInterval(t);
  }, [visible]);
  return (
    <Section id="forge" band>
      <div className="wrap flex flex-col gap-14">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-7">
            <Heading>
              Four strokes from prompt to <em>proof</em>.
            </Heading>
          </div>
          <Lead className="lg:col-span-5 lg:self-end">No queue for a sales call, no plan to pick. Connect, see the price, strike, and keep the receipt. The same four strokes work from the browser, the API, an MCP client or an agent's own wallet.</Lead>
        </div>
        <ol ref={ref} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-swarm="FORGING [STEPS]">
          {STRIKES.map((s, i) => (
            <li
              key={s.t}
              className={`relative flex flex-col gap-4 rounded-[4px] border p-6 transition-[border-color,background-color,box-shadow] duration-500 lg:p-7 ${active === i ? "border-aqua/70 bg-aqua/[0.05] shadow-[0_0_40px_-12px_rgb(108_203_227/0.5)]" : "border-seam bg-basalt"}`}
              data-reveal
              style={{ "--i": i } as React.CSSProperties}
            >
              {active === i && <span aria-hidden className="absolute inset-x-0 top-0 h-px origin-left bg-aqua motion-safe:animate-[step-bar_2200ms_linear]" />}
              <span className="flex items-baseline justify-between">
                <span className={`font-display text-[56px] font-semibold leading-none transition-colors duration-500 ${active === i ? "text-aqua" : "text-seam-2"}`}>{toRoman(i + 1)}</span>
                <span className="font-mono text-[11px] text-marble-3">{s.c}</span>
              </span>
              <span className="text-[19px] font-medium text-marble">{s.t}</span>
              <p className="text-[14.5px] leading-relaxed text-marble-2">{s.d}</p>
            </li>
          ))}
        </ol>
        <QuoteDemo />
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- III the arsenal */

function Arsenal() {
  const models = useModels();
  const [tab, setTab] = useState<"models" | "gpus" | "agents">("models");
  const tabs = [
    { id: "models", label: "Models", n: models.data?.length ?? 5 },
    { id: "gpus", label: "GPUs", n: 9 },
    { id: "agents", label: "Agents · x402", n: 2 },
  ] as const;
  return (
    <Section id="arsenal">
      <div className="wrap flex flex-col gap-12">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-7">
            <Heading>
              Open models, honest GPUs, and agents that pay their <em>own</em> way.
            </Heading>
          </div>
          <Lead className="lg:col-span-5 lg:self-end">Every model is open-weight with its license listed. Every GPU carries one hourly price. Every agent with USDC can use all of it without asking anyone for a key.</Lead>
        </div>

        <div className="flex flex-col gap-8">
          <div role="tablist" aria-label="Arsenal" className="flex gap-1 overflow-x-auto border-b border-seam">
            {tabs.map((t) => (
              <button
                key={t.id}
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`panel-${t.id}`}
                onClick={() => setTab(t.id)}
                className={`relative flex shrink-0 items-center gap-2.5 px-4 pb-4 pt-2 text-[15px] transition-colors ${tab === t.id ? "text-marble" : "text-marble-3 hover:text-marble-2"}`}
              >
                {t.label}
                <span className="font-mono text-[11px] text-marble-3">{String(t.n).padStart(2, "0")}</span>
                {tab === t.id && <span className="absolute inset-x-0 -bottom-px h-px bg-aqua" />}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="min-h-[420px]">
            {tab === "models" && (
              <div className="flex flex-col gap-6">
                <ModelRows models={models.data} />
                <Link to="/models" className="inline-flex items-center gap-2 self-start text-[14.5px] text-marble-2 transition-colors hover:text-marble">
                  Inputs, outputs and limits for every model <ArrowRight className="size-4" strokeWidth={1.5} />
                </Link>
              </div>
            )}
            {tab === "gpus" && (
              <div className="flex flex-col gap-6">
                <GpuTable />
                <p className="max-w-[70ch] text-[14.5px] leading-relaxed text-marble-3">
                  From a 24 GB RTX 3090 to a 180 GB B200, with a PyTorch image, Jupyter and SSH. Higher {BRAND.name} tiers unlock the datacenter and frontier classes. Rental opens with the token launch.
                </p>
              </div>
            )}
            {tab === "agents" && (
              <div className="grid gap-8 lg:grid-cols-[1fr_1.1fr]">
                <X402Flow />
                <Code code={X402_SAMPLE} file="agent.ts" lang="x402" />
              </div>
            )}
          </div>
        </div>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- IV why fornacia */

const GUARANTEES = [
  { i: Scale, t: "Quoted before it runs", d: "The price is fixed when you press the button, not at the end of the month." },
  { i: RotateCcw, t: "Refunded if it fails", d: "A failed job returns its full cost as credit, automatically. Paid by x402 too." },
  { i: KeyRound, t: "Caps on every key", d: "Give each API key its own daily dollar limit. A runaway script cannot drain you." },
  { i: FileCheck2, t: "Open models, listed licenses", d: "Apache-2.0 and MIT weights. What you forge is yours to use commercially." },
  { i: Receipt, t: "Receipts onchain", d: "From launch, every billed job is sealed in an hourly Merkle root on Elysium that you can verify." },
];

function Why() {
  return (
    <Section id="why" band>
      <div className="wrap flex flex-col gap-14">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-7">
            <Heading>
              Built so you never have to <em>trust</em> us blindly.
            </Heading>
          </div>
          <Lead className="lg:col-span-5 lg:self-end">The usual AI cloud asks for your card and your patience. We ask for a signature, show you the price, and put the numbers where anyone can check them.</Lead>
        </div>
        <CompareTable />
        <ul className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-5">
          {GUARANTEES.map((g, i) => (
            <li key={g.t} className="flex flex-col gap-3" data-reveal style={{ "--i": i } as React.CSSProperties}>
              <g.i className="size-5 text-bronze" strokeWidth={1.5} aria-hidden />
              <span className="text-[15.5px] font-medium text-marble">{g.t}</span>
              <p className="text-[14px] leading-relaxed text-marble-3">{g.d}</p>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- V the treasury */

const UTILITY = [
  { t: "Pay", d: `Pay for compute in $${BRAND.ticker} and receive 25% more credit than the same dollars in USDC.` },
  { t: "Burn", d: `Every $${BRAND.ticker} spent on compute is burned within the hour. Treasury HYPE can buy more from the pool and burn it too.` },
  { t: "Hold", d: "Hold to climb the tiers: free output every day, a priority queue, higher limits and the bigger GPUs." },
  { t: "Stake", d: "Lock it for extra compute credit every day, spent only on the forge. It counts toward your rank too." },
];

function Treasury() {
  return (
    <Section id="treasury" className="overflow-hidden">
      <div aria-hidden className="pointer-events-none absolute left-1/2 top-24 h-[520px] w-[520px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgb(196_154_99/0.08),transparent)] lg:left-[22%]" />
      <div className="wrap relative flex flex-col gap-16">
        <div className="grid items-center gap-14 lg:grid-cols-12">
          <div className="flex flex-col items-center gap-6 lg:col-span-5">
            <span data-swarm="SEALING [AERARIUM]" className="block w-full max-w-[340px]"><Seal size={340} className="h-auto w-full" /></span>
            <span className="label text-center">The {BRAND.name} seal · struck on every receipt</span>
          </div>
          <div className="flex flex-col gap-8 lg:col-span-7">
            <Heading>
              ${BRAND.ticker} is the fuel, not a <em>promise</em>.
            </Heading>
            <Lead>A compute token is only worth what it buys. ${BRAND.ticker} buys GPU work on the first day, is burned when it does, and gives the people who hold and stake it more of the forge.</Lead>
            <ol className="flex flex-col">
              {UTILITY.map((u, i) => (
                <li key={u.t} className="grid grid-cols-[36px_1fr] items-baseline gap-x-4 gap-y-1 border-t border-seam py-4 last:border-b sm:grid-cols-[48px_96px_1fr]" data-reveal style={{ "--i": i } as React.CSSProperties}>
                  <span className="font-inscription text-[13px] text-bronze">{toRoman(i + 1)}</span>
                  <span className="text-[16px] font-medium text-marble">{u.t}</span>
                  <p className="col-start-2 text-[14.5px] leading-relaxed text-marble-2 sm:col-start-auto">{u.d}</p>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-3">
              <Button to="/token" arrow>
                How ${BRAND.ticker} works
              </Button>
              <Button href={FORN.montra} kind="secondary" arrow>
                Trade on Montra
              </Button>
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <h3 className="font-display text-[30px] leading-tight text-marble sm:text-[36px]">The four ranks of the forge</h3>
            <Label>Live from /v1/tiers</Label>
          </div>
          <TierTable />
        </div>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- VI the ledger */

function Ledger() {
  return (
    <Section id="ledger" band>
      <div className="wrap flex flex-col gap-14">
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-7">
            <Heading>
              The numbers, kept in <em>public</em>.
            </Heading>
          </div>
          <Lead className="lg:col-span-5 lg:self-end">Rome kept its records in the Tabularium. We keep ours on an open endpoint anyone can read. These numbers come straight from the forge, unrounded and unedited.</Lead>
        </div>
        <LedgerStats />
        <Link to="/ledger" className="inline-flex items-center gap-2 self-start text-[14.5px] text-marble-2 transition-colors hover:text-marble">
          The full ledger: burns, receipts and GPU hours <ArrowRight className="size-4" strokeWidth={1.5} />
        </Link>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- VII the road */

function Road() {
  return (
    <Section id="road">
      <div className="wrap grid gap-14 lg:grid-cols-12">
        <div className="flex flex-col gap-6 lg:col-span-4 lg:sticky lg:top-28 lg:self-start">
          <Heading>
            The road, <em>milestone</em> by milestone.
          </Heading>
          <Lead>Each stone is marked by what is live today. We only move a milestone to "live" when you can use it.</Lead>
        </div>
        <div className="lg:col-span-8">
          <RoadList />
        </div>
      </div>
    </Section>
  );
}

/* ---------------------------------------------------------------- FAQ + close */

export const HOME_FAQ = [
  { q: `What is ${BRAND.name}?`, a: `A pay-per-output AI cloud on Elysium. You run open models for images, video, 3D and voice, and soon rent whole GPUs by the hour, paying in USDC, credit or $${BRAND.ticker}. A wallet is the only account you need.` },
  { q: `Do I need $${BRAND.ticker} to use it?`, a: `No. Agents can pay per request in USDC with x402, and accounts can top up with credit. Paying with $${BRAND.ticker} adds 25% credit, and holding it unlocks free daily output and priority.` },
  { q: "How do AI agents pay?", a: "With x402. The agent POSTs a job, receives a 402 with the price, signs a USDC authorization on HyperEVM or Elysium, and sends it back. Our relayer pays the gas. No account and no API key." },
  { q: "What happens if a job fails?", a: "Its full cost comes back as credit on the same account or paying wallet, automatically. You never pay for an output you did not receive." },
  { q: `Is $${BRAND.ticker} live yet?`, a: `Yes. It launched on Montra, Elysium's launchpad. The only official contract address is ${FORN.address}, the one shown on this site and on the ledger page. Anything else is not ours.` },
  { q: "Are the contracts audited?", a: "Not yet. They are written, tested and deployed on Elysium; every address is on the ledger page and the source is on /contracts. Treat the token contracts as early software and size your holdings accordingly." },
];

function Close() {
  return (
    <Section className="overflow-hidden" band>
      <div className="wrap grid gap-16 lg:grid-cols-12">
        <div className="flex flex-col gap-6 lg:col-span-5">
          
          <h2 className="display text-[34px] text-marble sm:text-[42px]" data-reveal>
            Asked at the gate
          </h2>
        </div>
        <div className="lg:col-span-7">
          <Faq items={HOME_FAQ} />
        </div>
      </div>
      <div className="wrap relative mt-28">
        <div className="relative flex flex-col items-center gap-8 overflow-hidden rounded-[4px] border border-seam bg-obsidian px-6 py-20 text-center">
          <Embers count={16} />
          <div aria-hidden className="absolute -bottom-40 left-1/2 h-80 w-[640px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgb(108_203_227/0.22),transparent)]" />
          <Seal size={120} turning={false} glow={false} />
          <h2 className="display relative max-w-[16ch] text-[42px] text-marble sm:text-[60px]" data-reveal>
            Strike your first <em>output</em>.
          </h2>
          <p className="relative max-w-[46ch] text-[17px] text-marble-2">Connect a wallet and forge an image in seconds. Holders get some every day for free.</p>
          <div className="relative flex flex-wrap justify-center gap-3">
            <Button to="/app" arrow>
              Open the Forge
            </Button>
            <Button to="/token" kind="secondary">
              About ${BRAND.ticker}
            </Button>
          </div>
        </div>
      </div>
    </Section>
  );
}

export default function Home() {
  useStats(); // warm the ledger and the nav chip
  return (
    <>
      <Hero />
      <Toll />
      <Forge />
      <Arsenal />
      <Why />
      <Treasury />
      {LEDGER_PUBLIC && <Ledger />}
      <Road />
      <Close />
    </>
  );
}
