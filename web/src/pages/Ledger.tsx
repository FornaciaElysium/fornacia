import { BRAND } from "../lib/brand";
import { API_URL, FORN, LEDGER_PUBLIC } from "../lib/config";
import { useStats, useX402 } from "../lib/data";
import { PageHero } from "../components/PageHero";
import { Button, Chip, CopyButton, Heading, Lead, Section } from "../components/ui";
import { LedgerStats } from "../components/blocks";

export default function Ledger() {
  const x = useX402();
  const s = useStats();
  const c = s.data?.chain.contracts ?? {};
  const rows: { k: string; v: string | null | undefined; note: string }[] = [
    { k: "x402 treasury", v: x.data?.payTo, note: "Receives every x402 payment" },
    ...(x.data?.networks ?? []).map((n) => ({ k: `x402 relayer · ${n.name}`, v: n.relayer, note: `Pays gas · ${n.relayerGasHype ?? "?"} HYPE left` })),
    ...(x.data?.networks ?? []).map((n) => ({ k: `USDC · ${n.name}`, v: n.asset, note: `${n.network} · ${n.scheme}` })),
    { k: `$${BRAND.ticker} token`, v: c.token ?? FORN.address, note: "Live on Montra" },
    { k: "ComputeCredits", v: c.credits, note: "Deposits and hourly burn" },
    { k: "UsageReceipts", v: c.receipts, note: "Hourly Merkle roots of billed jobs" },
    { k: "BuybackBurner", v: c.buybackBurner, note: "Buys and burns with treasury HYPE" },
    { k: "TokenStaking", v: c.staking, note: "Ranks and compute credit" },
    { k: "HolderEarn", v: c.holderEarn, note: "Holder fee share, under legal review" },
  ];
  return (
    <>
      <PageHero
        title={
          <>
            The ledger, open to <em>anyone</em>.
          </>
        }
        lead={
          LEDGER_PUBLIC
            ? "Rome kept its laws and accounts in the Tabularium for any citizen to read. Ours is an open endpoint: every output, every dollar and every burn, refreshed every thirty seconds."
            : "Rome kept its laws and accounts in the Tabularium for any citizen to read. Ours opens with the token launch. Until then, every wallet that takes a payment is listed here to check."
        }
      >
        {LEDGER_PUBLIC && (
          <div className="flex flex-wrap gap-3">
            <Button href={`${API_URL}/v1/stats`} kind="secondary" arrow>
              Read the raw JSON
            </Button>
          </div>
        )}
      </PageHero>

      <Section>
        <div className="wrap flex flex-col gap-10">
          <LedgerStats full />
        </div>
      </Section>

      <Section band>
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-4">
            <Heading>
              Follow the <em>money</em>.
            </Heading>
            <Lead>The wallets and contracts that touch your payments. Copy any of them into an explorer and check us.</Lead>
          </div>
          <ul className="divide-y divide-seam rounded-[4px] border border-seam lg:col-span-8">
            {rows.map((r) => (
              <li key={r.k} className="grid gap-2 px-5 py-4 sm:grid-cols-[1fr_auto] sm:items-center">
                <div className="flex flex-col gap-1">
                  <span className="text-[15px] text-marble">{r.k}</span>
                  <span className="font-mono text-[11.5px] text-marble-3">{r.note}</span>
                </div>
                {r.v ? (
                  <span className="flex items-center gap-1">
                    <code className="break-all font-mono text-[12.5px] text-verdigris">{r.v}</code>
                    <CopyButton text={r.v} label="Copy" />
                  </span>
                ) : (
                  <Chip tone="soon">Deploys at launch</Chip>
                )}
              </li>
            ))}
          </ul>
        </div>
      </Section>
    </>
  );
}
