import { Flame, Hand, Landmark, Coins, Sprout } from "lucide-react";
import { BRAND } from "../lib/brand";
import { FORN } from "../lib/config";
import { TokenAddress } from "../components/TokenAddress";
import { useStats } from "../lib/data";
import { toRoman } from "../lib/motion";
import { Seal } from "../components/Seal";
import { PageHero, ProblemAnswer } from "../components/PageHero";
import { Button, Chip, Heading, Lead, Section, short } from "../components/ui";
import { Faq, TierTable } from "../components/blocks";

const T = BRAND.ticker;

const UTILS = [
  { i: Coins, t: "Pay", k: "+25% credit", d: `Top up or pay in $${T} and every dollar of it buys 25% more compute than the same dollar in USDC.`, c: "ComputeCredits" },
  { i: Flame, t: "Burn", k: "Hourly", d: `Tokens behind used credit are burned every hour. Treasury HYPE can buy $${T} on its Montra pool and burn it in the same transaction.`, c: "ComputeCredits · BuybackBurner" },
  { i: Landmark, t: "Hold", k: "Four ranks", d: "Your rank is set by the lowest balance you held over the last 24 hours. It unlocks free daily output, higher limits, the priority queue and bigger GPUs.", c: "Tier oracle" },
  { i: Sprout, t: "Stake", k: "Compute credit", d: "Staked tokens receive daily compute credit, split by stake. It is spent only on the forge, cannot be withdrawn and stops accruing after seven days unclaimed. The rate is set by the gateway and can change.", c: "TokenStaking" },
  { i: Hand, t: "Fees", k: "Under legal review", d: "The pool's Montra creator fees are routed onchain by a splitter contract. A share for holders in HYPE is designed but switched on only if, and where, legal review allows it.", c: "FeeSplitter · HolderEarn" },
];

const CONTRACTS: [string, string][] = [
  ["token", `$${T} token`],
  ["credits", "ComputeCredits"],
  ["staking", "TokenStaking"],
  ["buybackBurner", "BuybackBurner"],
  ["feeSplitter", "FeeSplitter"],
  ["holderEarn", "HolderEarn"],
  ["receipts", "UsageReceipts"],
  ["oracle", "PriceOracle"],
];

export default function Token() {
  const stats = useStats();
  const contracts = stats.data?.chain.contracts;
  return (
    <>
      <PageHero
        title={
          <>
            ${T}, the fuel of the <em>forge</em>.
          </>
        }
        lead={`$${T} is the working token of ${BRAND.name}. Spend it on compute and get 25% more credit, hold it to unlock ranks with free daily output, and lock it for extra compute credit. What is spent is burned.`}
        aside={
          <div className="flex justify-center">
            <Seal size={360} className="h-auto w-full max-w-[360px]" />
          </div>
        }
      >
        <div className="flex flex-col gap-5">
          <TokenAddress className="max-w-[560px]" />
          <div className="flex flex-wrap items-center gap-3">
            <Button href={FORN.montra} arrow>
              Trade on Montra
            </Button>
            <Button to="/app" kind="secondary">
              Use the forge today
            </Button>
          </div>
        </div>
      </PageHero>

      <Section>
        <div className="wrap flex flex-col gap-12">
          <div className="flex flex-col gap-6">
            <Heading className="max-w-[22ch]">
              Most compute tokens never touch a <em>GPU</em>.
            </Heading>
          </div>
          <ProblemAnswer
            items={[
              { problem: "The token is a promise of a network that will exist later. Today it buys nothing.", answer: `The forge already runs five models. $${T} pays for them on day one.` },
              { problem: "Usage, if any, sells the token: providers dump what they are paid.", answer: `$${T} spent on compute is burned, not resold. Usage shrinks supply.` },
              { problem: "Perks are paid in more of the same token, printed for the purpose.", answer: "Nothing is minted for perks. Ranks and staking give compute on the forge, not new tokens." },
            ]}
          />
        </div>
      </Section>

      <Section band>
        <div className="wrap flex flex-col gap-12">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="flex flex-col gap-6 lg:col-span-7">
              <Heading>
                Pay, burn, rank, <em>stake</em>.
              </Heading>
            </div>
            <Lead className="lg:col-span-5 lg:self-end">Each use is enforced by a contract on Elysium or by the gateway's public rules, not by a promise in a deck.</Lead>
          </div>
          <ol className="grid gap-px overflow-hidden rounded-[4px] border border-seam bg-seam md:grid-cols-2 lg:grid-cols-3">
            {UTILS.map((u, i) => (
              <li key={u.t} className={`flex flex-col gap-4 bg-basalt p-7 ${i === 0 ? "lg:row-span-2 lg:justify-between lg:bg-slate" : ""}`} data-reveal style={{ "--i": i } as React.CSSProperties}>
                <div className="flex flex-col gap-4">
                  <span className="flex items-center justify-between">
                    <span className="font-inscription text-[13px] text-bronze">{toRoman(i + 1)}</span>
                    <u.i className="size-5 text-aqua" strokeWidth={1.5} aria-hidden />
                  </span>
                  <span className="flex items-baseline gap-3">
                    <span className={`font-display leading-none text-marble ${i === 0 ? "text-[56px]" : "text-[34px]"}`}>{u.t}</span>
                    <span className="font-mono text-[12px] text-aqua">{u.k}</span>
                  </span>
                  <p className="text-[14.5px] leading-relaxed text-marble-2">{u.d}</p>
                </div>
                <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">{u.c}</span>
              </li>
            ))}
            <li className="flex flex-col justify-between gap-6 bg-basalt p-7 md:col-span-2 lg:col-span-3">
              <span className="label">The loop</span>
              <p className="max-w-[56ch] font-display text-[26px] leading-snug text-marble">
                More outputs → more ${T} spent → more ${T} burned. The token is made to be used on the forge, not held for a return.
              </p>
            </li>
          </ol>
        </div>
      </Section>

      <Section>
        <div className="wrap flex flex-col gap-10">
          <div className="flex flex-col gap-6">
            <Heading>
              Plebs to <em>Senator</em>.
            </Heading>
            <Lead>Thresholds are set in dollars and converted to tokens with the 7-day average price, recomputed daily, so a price spike does not demote anyone overnight.</Lead>
          </div>
          <TierTable />
        </div>
      </Section>

      <Section band>
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            <Heading>
              Addresses, in <em>stone</em>.
            </Heading>
            <Lead>Every address appears here the moment it is deployed. Until then, any address claiming to be ${T} is not ours.</Lead>
          </div>
          <ul className="divide-y divide-seam rounded-[4px] border border-seam lg:col-span-7">
            {CONTRACTS.map(([k, name]) => {
              const addr = contracts?.[k];
              return (
                <li key={k} className="flex items-center justify-between gap-4 px-5 py-4">
                  <span className="text-[15px] text-marble">{name}</span>
                  {addr ? <span className="font-mono text-[13px] text-verdigris">{short(addr, 6)}</span> : <Chip tone="soon">Deploys at launch</Chip>}
                </li>
              );
            })}
          </ul>
        </div>
      </Section>

      <Section>
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-5">
            
            <h2 className="display text-[34px] text-marble sm:text-[42px]">About ${T}</h2>
          </div>
          <div className="lg:col-span-7">
            <Faq
              items={[
                { q: `Where will $${T} launch?`, a: `On Montra, the launchpad of Elysium. The pool's creator fees are routed onchain by a splitter contract; a share for holders is under legal review.` },
                { q: `Is $${T} an investment?`, a: `No. It is a utility token for buying compute on ${BRAND.name}. Nothing here promises a price, a return or an income, and nobody should buy it expecting one.` },
                { q: `Do I need $${T} to use ${BRAND.name}?`, a: "No. You can pay in USDC, by x402 or with credit. Paying with the token adds 25% credit, and holding it unlocks the ranks." },
                { q: "What is burned, exactly?", a: `Every hour the credits contract burns the $${T} that backs credit already spent. Separately, a buyback contract can spend treasury HYPE on $${T} and burns all of it in the same transaction, with a price guard against a pumped pool.` },
                { q: "What does staking give?", a: "Compute credit on the forge, split by stake each day. It is not cash, cannot be withdrawn or transferred, and its rate can change. Unstaking waits a fixed cooldown." },
                { q: "What are the risks?", a: `Its price can fall to zero. The contracts are tested but not yet audited. Holder features may change, pause or not be offered where you live. Do not buy more than you would spend on compute.` },
              ]}
            />
          </div>
        </div>
      </Section>
    </>
  );
}
