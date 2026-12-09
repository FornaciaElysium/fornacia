import type { Config } from "../config.ts";
import { big, type Db } from "../db.ts";
import { ensureUser, grantYield } from "../ledger.ts";

const ONE_TOKEN = 10n ** 18n;
const usdMicro = (usd: number) => BigInt(Math.round(usd * 1e6));

export interface YieldDay {
  day: number;
  budgetMicro: bigint;
  revenueMicro: bigint;
  stakers: number;
  totalStaked: bigint;
}

/**
 * Stake credit for `day` (a unix day): stakers share a budget of GPU credits in proportion to their
 * stake. The budget is a share of the previous day's paid revenue (credits bought with HYPE/USDC,
 * not stake, bonus or token credits), within a floor and a ceiling. Runs once per day; safe to rerun.
 */
export async function distributeYield(db: Db, cfg: Config, day: number): Promise<YieldDay | null> {
  const done = await db.query(`SELECT 1 FROM yield_days WHERE day = $1`, [day]);
  if (done.rows.length) return null;

  const from = new Date((day - 1) * 86_400_000).toISOString();
  const to = new Date(day * 86_400_000).toISOString();
  const rev = await db.query(
    `SELECT COALESCE(SUM(cost_micro - token_micro - yield_micro - promo_micro), 0) AS m FROM jobs
      WHERE status = 'done' AND paid_with = 'credits' AND finished_at >= $1 AND finished_at < $2`,
    [from, to],
  );
  // pods are billed by the minute: the paid part of each charge (not yield, not token credits)
  const podRev = await db.query(
    `SELECT COALESCE(SUM(-delta_micro - COALESCE((meta->>'fromToken')::bigint, 0) - COALESCE((meta->>'fromYield')::bigint, 0)
                         - COALESCE((meta->>'fromPromo')::bigint, 0)), 0) AS m
       FROM ledger WHERE kind = 'charge' AND ref LIKE 'pod:%' AND created_at >= $1 AND created_at < $2`,
    [from, to],
  );
  const revenueMicro = big(rev.rows[0]?.m) + big(podRev.rows[0]?.m);
  let budget = (revenueMicro * BigInt(cfg.YIELD_REVENUE_BPS)) / 10_000n;
  const lo = usdMicro(cfg.YIELD_MIN_DAILY_USD);
  const hi = usdMicro(cfg.YIELD_MAX_DAILY_USD);
  if (budget < lo) budget = lo;
  if (budget > hi) budget = hi;

  const { rows } = await db.query(`SELECT wallet, staked FROM token_balances WHERE staked >= $1 ORDER BY wallet`, [ONE_TOKEN.toString()]);
  const stakers = rows.map((r) => ({ wallet: String(r.wallet), staked: big(r.staked) }));
  const total = stakers.reduce((a, s) => a + s.staked, 0n);

  const out: YieldDay = { day, budgetMicro: budget, revenueMicro, stakers: stakers.length, totalStaked: total };
  await db.tx(async (q) => {
    const claim = await q.query(
      `INSERT INTO yield_days (day, budget_micro, revenue_micro, stakers, total_staked) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (day) DO NOTHING RETURNING day`,
      [day, budget.toString(), revenueMicro.toString(), stakers.length, total.toString()],
    );
    if (!claim.rows.length || budget === 0n || total === 0n) return;
    for (const s of stakers) {
      const grant = (budget * s.staked) / total;
      if (grant === 0n) continue;
      const u = await ensureUser(q, s.wallet);
      await grantYield(q, u.id, day, grant, grant * BigInt(cfg.YIELD_CAP_DAYS));
    }
  });
  return out;
}

/** The latest yield day, for the API: what one staked token earned. */
export async function latestYield(db: Db): Promise<(YieldDay & { microPerMillionTokens: bigint }) | null> {
  const { rows } = await db.query(`SELECT * FROM yield_days ORDER BY day DESC LIMIT 1`);
  const r = rows[0];
  if (!r) return null;
  const total = big(r.total_staked);
  const budget = big(r.budget_micro);
  return {
    day: Number(r.day),
    budgetMicro: budget,
    revenueMicro: big(r.revenue_micro),
    stakers: Number(r.stakers),
    totalStaked: total,
    microPerMillionTokens: total > 0n ? (budget * 1_000_000n * ONE_TOKEN) / total : 0n,
  };
}
