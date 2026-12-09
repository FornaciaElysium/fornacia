import type { Config } from "./config.ts";
import { big, type Queryable } from "./db.ts";

export const unixDay = (d = new Date()) => Math.floor(d.getTime() / 86_400_000);

/**
 * Try to cover `micro` from the free allowance. Both the per-wallet (tier) and the global daily budget
 * must have room; the global one protects the prepaid GPU balance.
 */
export async function tryUseFree(q: Queryable, cfg: Config, userId: number, micro: bigint, userCapMicro: bigint): Promise<boolean> {
  if (userCapMicro <= 0n) return false;
  const day = unixDay();
  const scopes: [string, bigint][] = [
    [`user:${userId}`, userCapMicro],
    ["global", BigInt(cfg.GLOBAL_DAILY_FREE_MICRO)],
  ];
  for (const [scope] of scopes) {
    await q.query(`INSERT INTO free_usage (scope, day) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [scope, day]);
  }
  for (const [scope, cap] of scopes) {
    const { rows } = await q.query(`SELECT micro FROM free_usage WHERE scope=$1 AND day=$2 FOR UPDATE`, [scope, day]);
    if (big(rows[0]?.micro) + micro > cap) return false;
  }
  for (const [scope] of scopes) {
    await q.query(`UPDATE free_usage SET micro = micro + $3 WHERE scope=$1 AND day=$2`, [scope, day, micro.toString()]);
  }
  return true;
}

export async function returnFree(q: Queryable, userId: number, micro: bigint, day: number): Promise<void> {
  for (const scope of [`user:${userId}`, "global"]) {
    await q.query(`UPDATE free_usage SET micro = GREATEST(micro - $3, 0) WHERE scope=$1 AND day=$2`, [scope, day, micro.toString()]);
  }
}
