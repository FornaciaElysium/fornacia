import { serve } from "@hono/node-server";
import type { Address } from "viem";
import { buildApp } from "./app.ts";
import { clients } from "./chain.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { expireOutputs, pollOpenJobs, type Ctx } from "./jobs.ts";
import { MockProvider } from "./providers/mock.ts";
import { RunPodProvider } from "./providers/runpod.ts";
import { cachedTierLookup, loadThresholds, recomputeThresholds, tierOf } from "./tiers.ts";
import { burnBatch } from "./workers/burner.ts";
import { indexDeposits } from "./workers/indexer.ts";
import { postPrices } from "./workers/oracle.ts";
import { sealHours } from "./workers/receipts.ts";
import { samplePrice } from "./workers/priceSampler.ts";
import { indexTokenTransfers } from "./workers/tokenIndexer.ts";
import { earnProof, holderEarnAbi, runEarnEpoch } from "./workers/earn.ts";
import { harvestFees, runBuyback } from "./workers/keepers.ts";
import { distributeYield } from "./workers/yield.ts";
import { unixDay } from "./holders.ts";
import { tickPods, type PodCtx } from "./pods.ts";
import { MockPods, RunPodPods } from "./providers/pods.ts";
import { sweepX402, viemRails, x402Enabled } from "./x402.ts";
import { prizesMicro, settleContests } from "./gallery.ts";
import { tidyCharacters } from "./characters.ts";

// A stray rejected promise (a background RPC or provider call nobody awaited) is logged; it must
// not take down the API and every worker loop with it.
process.on("unhandledRejection", (e) => console.error("[unhandled rejection]", e instanceof Error ? e.message : String(e)));

const cfg = loadConfig();
if (process.env.NODE_ENV === "production" && cfg.FILE_SECRET.startsWith("dev-only")) {
  console.error("FILE_SECRET is the development default. Set a random 32+ character secret before running in production.");
  process.exit(1);
}
prizesMicro(cfg); // a bad CONTEST_PRIZES_USD stops the start, not the first settlement
const db = await openDb(cfg.DATABASE_URL);
const chain = clients(cfg);

const provider =
  cfg.PROVIDER === "runpod"
    ? new RunPodProvider(cfg.RUNPOD_API_KEY ?? "", JSON.parse(cfg.RUNPOD_ENDPOINTS) as Record<string, string>)
    : new MockProvider();

let healthy = true;
const earnContract = cfg.HOLDER_EARN_ADDRESS as Address | undefined;
const ctx: Ctx = {
  db,
  cfg,
  provider,
  tierOf: cachedTierLookup((w) => tierOf(db, cfg, w)),
  providerHealthy: () => healthy,
  pods:
    cfg.PODS_ENABLED === "true"
      ? cfg.PROVIDER === "runpod"
        ? new RunPodPods(cfg.RUNPOD_API_KEY ?? "")
        : new MockPods()
      : undefined,
  earnStatus: earnContract
    ? async (wallet) => {
        const he = { address: earnContract, abi: holderEarnAbi } as const;
        const [active, claimed] = await Promise.all([
          chain.pub.readContract({ ...he, functionName: "active" }),
          chain.pub.readContract({ ...he, functionName: "claimed", args: [wallet as Address] }),
        ]);
        const p = await earnProof(db, wallet, active[0]);
        if (!p) return null;
        return {
          contract: earnContract,
          epoch: p.epoch,
          cumulativeWei: p.cumulative.toString(),
          claimedWei: claimed.toString(),
          claimableWei: (p.cumulative > claimed ? p.cumulative - claimed : 0n).toString(),
          proof: p.proof, // claim(account, cumulativeWei, proof) on the contract; anyone may send it, HYPE goes to the account
        };
      }
    : undefined,
};

// Production verifier: EOAs and smart wallets (ERC-1271 / ERC-6492) through the chain.
const x402 = x402Enabled(cfg) ? viemRails(cfg) : [];
const app = buildApp(ctx, ({ address, message, signature }) => chain.pub.verifyMessage({ address, message, signature }), { x402 });
for (const r of x402) console.log(`x402 on ${r.label} (${r.network}, ${r.scheme}): relayer ${r.relayer}, pay to ${cfg.X402_PAY_TO}`);
serve({ fetch: app.fetch, port: cfg.PORT });
console.log(`gateway on :${cfg.PORT} (provider=${provider.name})`);

/** Run `fn` every `ms`, never overlapping, logging failures instead of crashing. */
function every(name: string, ms: number, fn: () => Promise<unknown>) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      console.error(`[${name}]`, (e as Error).message);
    } finally {
      busy = false;
    }
  };
  void tick();
  setInterval(tick, ms);
}

every("jobs", 3_000, () => pollOpenJobs(ctx));
if (x402.length) every("x402-sweep", 60_000, () => sweepX402(db, x402));
every("provider-balance", 60_000, async () => {
  const bal = await provider.balanceUsd();
  const ok = bal == null || bal >= cfg.PROVIDER_LOW_BALANCE_USD;
  if (!ok && healthy) console.warn(`[provider-balance] low: $${bal}. Free outputs paused; top up the provider.`);
  healthy = ok;
});
every("file-retention", 60 * 60_000, async () => {
  const r = await expireOutputs(ctx);
  if (r.marked || r.removed) console.log(`[file-retention] expired ${r.marked} outputs, removed ${r.removed} folders`);
});
every("indexer", 10_000, () => indexDeposits(db, cfg, chain.pub));
every("oracle", 5 * 60_000, () => postPrices(cfg, chain));
every("receipts", 5 * 60_000, () => sealHours(db, cfg, chain));
every("burn", 60 * 60_000, () => burnBatch(db, cfg, chain));

// Holder tiers: everything below starts by itself once TOKEN_ADDRESS is set after launch.
every("token-transfers", 30_000, () => indexTokenTransfers(db, cfg, chain.pub));
every("token-price", 15 * 60_000, () => samplePrice(db, cfg));
// GPU rental: bill every open pod each minute and stop those whose owner runs out of credit.
every("pods", 60_000, async () => {
  if (!ctx.pods) return;
  const r = await tickPods(ctx as PodCtx);
  if (r.stopped) console.log(`[pods] billed ${r.billed}, stopped ${r.stopped}`);
});

// Token utility loops: each does nothing until its contract address is set.
every("gpu-yield", 10 * 60_000, async () => {
  if (!cfg.STAKING_ADDRESS) return;
  const y = await distributeYield(db, cfg, unixDay());
  if (y) console.log(`[gpu-yield] day ${y.day}: $${Number(y.budgetMicro) / 1e6} to ${y.stakers} stakers (revenue $${Number(y.revenueMicro) / 1e6})`);
});
every("fee-harvest", 60 * 60_000, async () => {
  const got = await harvestFees(cfg, chain);
  if (got) console.log(`[fee-harvest] split ${Number(got) / 1e18} HYPE of creator fees`);
});
every("earn", 60 * 60_000, async () => {
  const r = await runEarnEpoch(db, cfg, chain);
  if (r) console.log(`[earn] epoch ${r.epoch}: ${Number(r.added) / 1e18} HYPE to ${r.holders} holders (${r.tx})`);
});
every("buyback", 30 * 60_000, async () => {
  const r = await runBuyback(cfg, chain);
  if (r) console.log(`[buyback] spent ${Number(r.hypeIn) / 1e18} HYPE; ${Number(r.burned) / 1e18} tokens burned in total`);
});

every("contest", 30 * 60_000, async () => {
  for (const w of await settleContests(ctx)) {
    console.log(`[contest] week ${w.week} settled: ${w.winners.map((x) => `#${x.rank} ${x.author} ${x.votes} votes $${x.prizeUsd}`).join(", ") || "no winner"}`);
  }
});

every("characters", 10 * 60_000, async () => {
  const r = await tidyCharacters(ctx);
  if (r.datasets || r.drafts || r.loras) console.log(`[characters] removed ${r.datasets} picture folders, ${r.drafts} old drafts, ${r.loras} LoRAs of deleted characters`);
});

every("tier-thresholds", 10 * 60_000, async () => {
  const s = await loadThresholds(db);
  // first thresholds as soon as a price exists, then once a day
  if (!s || Date.now() / 1000 - s.current.computedAt >= 86_400) {
    const t = await recomputeThresholds(db, cfg);
    if (t) console.log(`[tier-thresholds] holder=${t.holder} pro=${t.pro} elite=${t.elite} tokens (${t.samples} price samples)`);
  }
});
