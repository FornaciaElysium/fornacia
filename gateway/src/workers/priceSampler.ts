import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { fetchHypeUsd, fetchTokenInHype, mul1e18 } from "./oracle.ts";

/**
 * Record the token's USD price (token price in HYPE from its Montra pool x HYPE/USD from
 * Hyperliquid). Runs every 15 minutes; tier thresholds average these samples.
 */
export async function samplePrice(db: Db, cfg: Config, fetchFn: typeof fetch = fetch, now = new Date()): Promise<bigint | null> {
  if (!cfg.TOKEN_ADDRESS) return null;
  const [hype, inHype] = await Promise.all([fetchHypeUsd(fetchFn), fetchTokenInHype(cfg.TOKEN_ADDRESS, fetchFn)]);
  const usd = mul1e18(inHype, hype);
  if (usd <= 0n) return null;
  await db.query(
    `INSERT INTO token_prices (ts, usd_1e18, hype_usd, token_in_hype) VALUES ($1, $2, $3, $4) ON CONFLICT (ts) DO NOTHING`,
    [now.toISOString(), usd.toString(), hype, inHype],
  );
  return usd;
}
