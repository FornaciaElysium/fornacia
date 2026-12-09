import { BRAND } from "../lib/brand";
import { useGpus } from "../lib/data";
import { toRoman } from "../lib/motion";
import { Dither } from "../components/Dither";
import { PageHero, ProblemAnswer } from "../components/PageHero";
import { Button, Chip, Code, Heading, Lead, Plate, Section } from "../components/ui";
import { GpuTable, TierTable } from "../components/blocks";

const STEPS = [
  { t: "Pick a GPU", d: "Nine classes from RTX 3090 to B200. One hourly price each, shown before you start." },
  { t: "Add your SSH key", d: "Paste a public key. The machine boots a PyTorch 2.8 image with CUDA 12.8 and Jupyter." },
  { t: "Work", d: "SSH in or open Jupyter in the browser. Billing runs per minute from your credit." },
  { t: "Stop", d: "Stop it from the dashboard, the API or an agent. Billing stops at that moment." },
];

export default function Gpus() {
  const gpus = useGpus();
  return (
    <>
      <PageHero
        title={
          <>
            Whole GPUs, by the <em>hour</em>.
          </>
        }
        lead={`When an output is not enough: rent the entire machine. Train, fine-tune or serve your own model on a GPU from 24 GB to 180 GB, billed per minute from the same ${BRAND.name} credit.`}
        aside={
          <Plate caption={<span>Fig. III · Vulcanus, forged on {BRAND.name}</span>}>
            <Dither src="/art/bust1.webp" heat className="aspect-[4/5] w-full" focusY={0.35} label="A bearded marble bust of Vulcan, rendered as dots" />
          </Plate>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          {gpus.data?.open ? (
            <Button to="/app/account" arrow>
              Rent a GPU
            </Button>
          ) : (
            <Chip tone="soon">GPU rental opens at the token launch</Chip>
          )}
          <Button to="/pricing" kind="secondary">
            See all prices
          </Button>
        </div>
      </PageHero>

      <Section>
        <div className="wrap flex flex-col gap-12">
          <div className="flex flex-col gap-6">
            <Heading className="max-w-[22ch]">
              Renting a GPU should not take a <em>procurement</em> process.
            </Heading>
          </div>
          <ProblemAnswer
            items={[
              { problem: "Hyperscalers want quota requests, contracts and a company card before they hand over one H100.", answer: "Sign in with a wallet and start a machine. No quota ticket, no sales call." },
              { problem: "Marketplaces show forty listings of the same card at forty prices with different reliability.", answer: "One price per GPU class. We pick a healthy machine and keep a margin floor so it stays available." },
              { problem: "Hourly rounding and idle minutes add up on every short experiment.", answer: "Billed per minute from your credit, and you can stop at any time from the dashboard, the API or an agent." },
            ]}
          />
        </div>
      </Section>

      <Section band>
        <div className="wrap flex flex-col gap-10">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="flex flex-col gap-6 lg:col-span-7">
              <Heading>Nine classes, one price each.</Heading>
            </div>
            <Lead className="lg:col-span-5 lg:self-end">Live list prices from the gateway. Higher tiers unlock the datacenter and frontier cards; consumer and professional cards are open to everyone.</Lead>
          </div>
          <GpuTable />
        </div>
      </Section>

      <Section>
        <div className="wrap grid gap-14 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            <Heading>Four steps, no console.</Heading>
            <ol className="mt-4 flex flex-col">
              {STEPS.map((s, i) => (
                <li key={s.t} className="grid grid-cols-[44px_1fr] gap-4 border-t border-seam py-5 last:border-b" data-reveal style={{ "--i": i } as React.CSSProperties}>
                  <span className="font-inscription text-[14px] text-bronze">{toRoman(i + 1)}</span>
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[16px] font-medium text-marble">{s.t}</span>
                    <p className="text-[14.5px] leading-relaxed text-marble-2">{s.d}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div className="flex flex-col gap-6 lg:col-span-7">
            <Code
              file="rent.sh"
              lang="api · when rental is open"
              code={`# what can start right now, with hours left in each budget
curl -s $API/v1/capacity

# start a machine (billed per minute from your credit)
curl -s $API/v1/pods -H "authorization: Bearer $GPU_API_KEY" \\
  -H 'content-type: application/json' \\
  -d '{"gpu":"rtx4090","image":"pytorch","sshPublicKey":"ssh-ed25519 AAAA… you@laptop"}'

# stop it when the work is done
curl -s -X DELETE $API/v1/pods/<id> -H "authorization: Bearer $GPU_API_KEY"`}
            />
            <p className="text-[14px] leading-relaxed text-marble-3">Agents get the same through MCP: list_gpus, rent_gpu, get_gpu and stop_gpu. The agent skill tells them to ask you before renting and to stop the machine when the job is done.</p>
          </div>
        </div>
      </Section>

      <Section band>
        <div className="wrap flex flex-col gap-10">
          <div className="flex flex-col gap-6">
            <Heading>
              Hold more, reach the <em>bigger</em> iron.
            </Heading>
          </div>
          <TierTable />
        </div>
      </Section>
    </>
  );
}
