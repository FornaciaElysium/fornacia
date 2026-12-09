import { BRAND } from "../lib/brand";
import { KIND_LABEL, MODEL_META, useModels } from "../lib/data";
import { PageHero } from "../components/PageHero";
import { Button, Chip, Heading, Label, Lead, Section } from "../components/ui";
import { Faq, GpuTable, QuoteDemo, TierTable } from "../components/blocks";

const WAYS = [
  { t: "USDC by x402", d: "Per request, no account. HyperEVM or Elysium. The relayer pays the gas.", s: "live" as const, k: "Live" },
  { t: `$${BRAND.ticker}`, d: "Top up in the token and receive 25% more credit. The token behind spent credit is burned.", s: "soon" as const, k: "At launch" },
  { t: "HYPE or USDC credit", d: "Deposit once on Elysium, spend across models and GPUs, keep a balance.", s: "soon" as const, k: "At launch" },
  { t: "Holder allowance", d: "Holders receive free output every day on the image and voice models.", s: "soon" as const, k: "At launch" },
];

export default function Pricing() {
  const models = useModels();
  return (
    <>
      <PageHero
        title={
          <>
            Pay for the output. <em>Nothing</em> else.
          </>
        }
        lead="No plan, no seat, no minimum. Every price is a list price in dollars, quoted before the job runs and refunded in full if it fails."
      />

      <Section>
        <div className="wrap flex flex-col gap-10">
          <div className="flex flex-col gap-6">
            <Heading>Per output, to the cent.</Heading>
          </div>
          <div className="overflow-x-auto rounded-[4px] border border-seam" data-reveal>
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead>
                <tr className="bg-slate-2">
                  {["Model", "Kind", "Price", "Holders"].map((h) => (
                    <th key={h} scope="col" className="label px-5 py-3.5 font-normal">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(models.data ?? []).map((m) => (
                  <tr key={m.id} className="border-t border-seam">
                    <td className="px-5 py-4 text-[15px] text-marble">{m.title}</td>
                    <td className="px-5 py-4 text-[14px] text-marble-2">{KIND_LABEL[m.kind]}</td>
                    <td className="px-5 py-4 font-mono text-[14px] text-marble">{MODEL_META[m.id]?.price}</td>
                    <td className="px-5 py-4 text-[14px]">{m.freeForHolders ? <span className="text-verdigris">In free allowance</span> : <span className="text-marble-3">Paid</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <QuoteDemo />
        </div>
      </Section>

      <Section band>
        <div className="wrap flex flex-col gap-10">
          <div className="flex flex-col gap-6">
            <Heading>Per hour, billed per minute.</Heading>
          </div>
          <GpuTable />
        </div>
      </Section>

      <Section>
        <div className="wrap flex flex-col gap-10">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="flex flex-col gap-6 lg:col-span-7">
              <Heading>
                Four ways in, one <em>price</em> list.
              </Heading>
            </div>
            <Lead className="lg:col-span-5 lg:self-end">Prices are in dollars whichever way you pay. Paying in ${BRAND.ticker} simply gets you more of them.</Lead>
          </div>
          <ul className="grid gap-px overflow-hidden rounded-[4px] border border-seam bg-seam sm:grid-cols-2 lg:grid-cols-4">
            {WAYS.map((w, i) => (
              <li key={w.t} className="flex flex-col gap-4 bg-obsidian p-6" data-reveal style={{ "--i": i } as React.CSSProperties}>
                <Chip tone={w.s} className="self-start">
                  {w.k}
                </Chip>
                <span className="text-[17px] font-medium text-marble">{w.t}</span>
                <p className="text-[14px] leading-relaxed text-marble-2">{w.d}</p>
              </li>
            ))}
          </ul>
          <div className="flex flex-col gap-6 pt-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <h3 className="font-display text-[30px] leading-tight text-marble sm:text-[36px]">What holding unlocks</h3>
              <Label>Live from /v1/tiers</Label>
            </div>
            <TierTable />
          </div>
        </div>
      </Section>

      <Section band>
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            
            <h2 className="display text-[34px] text-marble sm:text-[42px]">About pricing</h2>
            <Button to="/app" arrow className="self-start">
              Open the Forge
            </Button>
          </div>
          <div className="lg:col-span-7">
            <Faq
              items={[
                { q: "Is there a minimum or a monthly fee?", a: "No. You pay for each output or each minute of GPU, nothing else." },
                { q: "What if a job fails?", a: "Its full price comes back as credit, automatically, whether you paid with credit or with x402." },
                { q: "Can prices change?", a: "List prices follow GPU costs and are always shown here and in the API. A job keeps the price it was quoted." },
                { q: "How do I limit spend for a script or an agent?", a: "Give its API key a daily dollar cap. Calls above the cap get a 429, nothing is billed." },
              ]}
            />
          </div>
        </div>
      </Section>
    </>
  );
}
