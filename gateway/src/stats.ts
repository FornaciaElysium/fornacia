import type { Config } from "./config.ts";
import type { Db } from "./db.ts";

/**
 * Public usage numbers, each one checkable: burns, receipt roots and Earn epochs carry the
 * transaction that put them onchain, next to the contract addresses.
 */

const usd = (micro: unknown) => (Number(micro ?? 0) / 1e6).toFixed(2);
/** 18-decimal integer (as text) to a decimal string, exact. */
const units18 = (v: unknown) => {
  const n = BigInt(String(v ?? "0").split(".")[0] || "0");
  const whole = n / 10n ** 18n;
  const frac = (n % 10n ** 18n).toString().padStart(18, "0").slice(0, 4);
  return `${whole}.${frac}`;
};

export async function publicStats(db: Db, cfg: Config) {
  const one = async (sql: string) => (await db.query(sql)).rows[0] ?? {};
  const [jobs, byModel, pods, burns, lastBurn, receipts, lastReceipt, earn, users] = await Promise.all([
    // a character training is paid for but is not an output: it is left out of the output counts
    one(`SELECT COUNT(*) FILTER (WHERE model <> 'character-train') AS n,
                COUNT(*) FILTER (WHERE paid_with = 'free') AS free,
                -- what people paid for: stake credit and contest prize credit are not payments
                COALESCE(SUM(cost_micro - yield_micro - promo_micro) FILTER (WHERE paid_with = 'credits'), 0) AS paid,
                COUNT(*) FILTER (WHERE finished_at > now() - interval '24 hours' AND model <> 'character-train') AS day,
                COUNT(*) FILTER (WHERE model = 'character-train') AS trained
           FROM jobs WHERE status = 'done'`),
    db.query(`SELECT model, COUNT(*) AS n FROM jobs WHERE status = 'done' AND model <> 'character-train' GROUP BY model ORDER BY n DESC`),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(billed_micro), 0) AS billed,
                COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(ended_at, billed_until) - created_at))), 0) AS secs
           FROM pods WHERE provider_ref IS NOT NULL`),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(units), 0) AS units FROM burns WHERE tx_hash IS NOT NULL`),
    one(`SELECT tx_hash, created_at FROM burns WHERE tx_hash IS NOT NULL ORDER BY created_at DESC LIMIT 1`),
    one(`SELECT COUNT(*) AS n, COALESCE(SUM(count), 0) AS jobs FROM receipts WHERE tx_hash IS NOT NULL`),
    one(`SELECT hour, root, count, tx_hash FROM receipts WHERE tx_hash IS NOT NULL ORDER BY hour DESC LIMIT 1`),
    one(`SELECT epoch, allocated, holders, tx FROM earn_epochs WHERE tx IS NOT NULL ORDER BY epoch DESC LIMIT 1`),
    one(`SELECT COUNT(*) AS n FROM users`),
  ]);
  return {
    generatedAt: new Date().toISOString(),
    outputs: {
      total: Number(jobs.n ?? 0),
      last24h: Number(jobs.day ?? 0),
      free: Number(jobs.free ?? 0),
      paidUsd: usd(jobs.paid),
      byModel: Object.fromEntries(byModel.rows.map((r) => [String(r.model), Number(r.n)])),
    },
    charactersTrained: Number(jobs.trained ?? 0),
    gpuRental: { machines: Number(pods.n ?? 0), hours: (Number(pods.secs ?? 0) / 3600).toFixed(1), billedUsd: usd(pods.billed) },
    wallets: Number(users.n ?? 0),
    burned: {
      batches: Number(burns.n ?? 0),
      tokens: units18(burns.units),
      lastTx: lastBurn.tx_hash ?? null,
    },
    receipts: {
      roots: Number(receipts.n ?? 0),
      jobsSealed: Number(receipts.jobs ?? 0),
      last: lastReceipt.root
        ? { hour: new Date(Number(lastReceipt.hour) * 3_600_000).toISOString(), root: lastReceipt.root, jobs: Number(lastReceipt.count), tx: lastReceipt.tx_hash }
        : null,
    },
    earn: earn.epoch != null
      ? { epoch: Number(earn.epoch), hypeAllocated: units18(earn.allocated), holders: Number(earn.holders), tx: earn.tx }
      : null,
    chain: {
      chainId: cfg.CHAIN_ID,
      contracts: {
        credits: cfg.CREDITS_ADDRESS ?? null,
        receipts: cfg.RECEIPTS_ADDRESS ?? null,
        oracle: cfg.ORACLE_ADDRESS ?? null,
        token: cfg.TOKEN_ADDRESS ?? null,
        staking: cfg.STAKING_ADDRESS ?? null,
        holderEarn: cfg.HOLDER_EARN_ADDRESS ?? null,
        feeSplitter: cfg.FEE_SPLITTER_ADDRESS ?? null,
        buybackBurner: cfg.BUYBACK_ADDRESS ?? null,
      },
    },
  };
}

/** Cached for a minute: the route is public. */
export function cachedStats(db: Db, cfg: Config, ttlMs = 60_000) {
  let at = 0;
  let value: Promise<Awaited<ReturnType<typeof publicStats>>> | null = null;
  return () => {
    if (!value || Date.now() - at > ttlMs) {
      at = Date.now();
      value = publicStats(db, cfg).catch((e) => {
        value = null;
        throw e;
      });
    }
    return value;
  };
}
