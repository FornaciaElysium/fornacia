import { ArrowUpRight, ChevronDown } from "lucide-react";
import source from "virtual:contract-source";
import { PageHero } from "../components/PageHero";
import { Chip, CopyButton, Section } from "../components/ui";

const ROLE: Record<string, string> = {
  "ComputeCredits.sol":
    "The cashier. Deposits in HYPE, USDC or the token emit an event the gateway turns into credits. Burns the tokens behind used credits each hour. Refunds once per id, with a daily cap. Withdrawals go only to the treasury.",
  "UsageReceipts.sol": "One write-once Merkle root per hour of billed jobs. Anyone can verify a receipt against it.",
  "PriceOracle.sol":
    "Prices pushed from Hyperliquid into a ring buffer. Reads the lower of spot and time-weighted price, and rejects stale or jumpy updates.",
  "FeeSplitter.sol": "Deployed but not in use: the Montra creator fees stay with the creator wallet. It can split such fees between the holder contract and the treasury at fixed shares.",
  "HolderEarn.sol":
    "Pays HYPE to holders from cumulative Merkle roots. A root must be fully funded and waits a delay before it can be claimed, so it can be vetoed.",
  "TokenStaking.sol": "Locks tokens for tiers and API perks. No owner. Unstaking waits a fixed cooldown set at deploy; exits never depend on reward calls.",
  "BuybackBurner.sol":
    "Buys the token on its Montra pool and burns it in the same transaction. Slippage is bounded by the oracle, with limits per call and per day.",
  "interfaces/IMontra.sol": "The parts of Montra's launch contracts the others call.",
};

const TOTAL = source.reduce((n, f) => n + f.lines, 0);

export default function Contracts() {
  return (
    <>
      <PageHero
        title={
          <>
            Read the <em>contracts</em>.
          </>
        }
        lead="Every contract that holds or moves funds, in full. They are deployed on Elysium, and each address is listed on the ledger page. They have not been audited yet."
      >
        <div className="flex flex-wrap gap-2">
          <Chip tone="live">Deployed on Elysium</Chip>
          <Chip tone="soon">Audit pending</Chip>
          <Chip>
            {source.length} files · {TOTAL.toLocaleString("en-US")} lines · Solidity
          </Chip>
        </div>
      </PageHero>
      <Section>
        <div className="wrap flex max-w-[1080px] flex-col gap-3">
          {source.map((f) => (
            <details key={f.path} id={f.path.replace(/\W/g, "-")} className="group rounded-[4px] border border-seam bg-basalt open:border-seam-2">
              <summary className="flex cursor-pointer list-none flex-col gap-3 p-5 sm:flex-row sm:items-start sm:justify-between sm:gap-8 [&::-webkit-details-marker]:hidden">
                <div className="flex flex-col gap-2">
                  <span className="font-mono text-[15px] text-marble">{f.path}</span>
                  <span className="max-w-[72ch] text-[14.5px] leading-relaxed text-marble-2">{ROLE[f.path] ?? ""}</span>
                </div>
                <span className="flex shrink-0 items-center gap-4 font-mono text-[11.5px] uppercase tracking-[0.12em] text-marble-3">
                  {f.lines} lines
                  <ChevronDown className="size-4 transition-transform group-open:rotate-180" strokeWidth={1.75} aria-hidden />
                </span>
              </summary>
              <div data-swarm-skip className="border-t border-seam">
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <span className="truncate font-mono text-[11px] text-marble-3" title="SHA-256 of the file as served">
                    sha256 {f.sha256}
                  </span>
                  <span className="flex items-center gap-1">
                    <CopyButton text={f.code} />
                    <a
                      href={`/source/${f.path}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-7 items-center gap-1.5 rounded-[2px] px-2 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:bg-white/5 hover:text-marble"
                    >
                      Raw <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
                    </a>
                  </span>
                </div>
                <pre className="max-h-[70vh] overflow-auto border-t border-seam p-4 font-mono text-[12.5px] leading-[1.65] text-marble-2 [tab-size:4]">
                  <code>{f.code}</code>
                </pre>
              </div>
            </details>
          ))}
          <p className="pt-6 text-[14px] leading-relaxed text-marble-3">
            Built with Foundry and OpenZeppelin. Addresses will be listed here, and the source verified on the explorer, at deploy. Nothing on this page is an
            offer of a financial product.
          </p>
        </div>
      </Section>
    </>
  );
}
