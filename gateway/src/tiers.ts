import type { Config } from "./config.ts";
import { big, type Queryable } from "./db.ts";

/**
 * Holder tiers. Thresholds are set in USD; the token amounts follow the market by themselves:
 * once a day they are recomputed from the average price of the last TIER_PRICE_DAYS days.
 * A wallet's tier uses its LOWEST balance over the last TIER_HOLD_HOURS, so buying and
 * selling right away does not unlock anything.
 */

export type TierId = "none" | "holder" | "pro" | "elite";
export const TIER_ORDER: TierId[] = ["none", "holder", "pro", "elite"];

export interface TierPerks {
  id: TierId;
  title: string;
  freeDailyMicro: bigint; // free outputs per wallet per UTC day (image/audio models)
  requestsPerMinute: number; // API rate limit
  concurrentJobs: number; // jobs running at once
  priority: boolean; // jumps the queue when capacity is short
  gpuClasses: string[]; // rentable GPU classes
  earlyAccess: boolean; // new models before the public
}

export const PERKS: Record<TierId, TierPerks> = {
  none: {
    id: "none", title: "Public", freeDailyMicro: 0n, requestsPerMinute: 20, concurrentJobs: 1,
    priority: false, gpuClasses: ["consumer", "pro"], earlyAccess: false,
  },
  holder: {
    id: "holder", title: "Holder", freeDailyMicro: 250_000n, requestsPerMinute: 60, concurrentJobs: 2,
    priority: false, gpuClasses: ["consumer", "pro"], earlyAccess: false,
  },
  pro: {
    id: "pro", title: "Pro", freeDailyMicro: 1_000_000n, requestsPerMinute: 200, concurrentJobs: 5,
    priority: true, gpuClasses: ["consumer", "pro", "datacenter"], earlyAccess: true,
  },
  elite: {
    id: "elite", title: "Elite", freeDailyMicro: 3_000_000n, requestsPerMinute: 600, concurrentJobs: 10,
    priority: true, gpuClasses: ["consumer", "pro", "datacenter", "top"], earlyAccess: true,
  },
};

const ONE = 10n ** 18n;

export interface Thresholds {
  /** whole tokens needed per tier */
  holder: bigint;
  pro: bigint;
  elite: bigint;
  /** price used, USD per whole token, 18 decimals */
  priceUsd1e18: bigint;
  computedAt: number; // unix seconds
  samples: number;
}

interface Stored {
  current: Thresholds;
  previous: Thresholds | null;
  raisedAt: number | null; // when thresholds last went UP (starts the grace window)
}

const ser = (t: Thresholds) => ({ ...t, holder: String(t.holder), pro: String(t.pro), elite: String(t.elite), priceUsd1e18: String(t.priceUsd1e18) });
const de = (o: Record<string, unknown>): Thresholds => ({
  holder: big(o.holder), pro: big(o.pro), elite: big(o.elite), priceUsd1e18: big(o.priceUsd1e18),
  computedAt: Number(o.computedAt), samples: Number(o.samples),
});

/** Whole tokens worth `usd` at `price1e18`, rounded up. */
export function tokensFor(usd: number, price1e18: bigint): bigint {
  const usd1e18 = BigInt(Math.round(usd * 1e6)) * 10n ** 12n;
  return (usd1e18 + price1e18 - 1n) / price1e18; // ceil(usd / price)
}

export async function loadThresholds(q: Queryable): Promise<Stored | null> {
  const { rows } = await q.query(`SELECT v FROM kv WHERE k = 'tiers'`);
  if (!rows[0]) return null;
  const o = JSON.parse(String(rows[0].v));
  return { current: de(o.current), previous: o.previous ? de(o.previous) : null, raisedAt: o.raisedAt ?? null };
}

/**
 * Recompute thresholds from the average sampled price. Returns null (and keeps the old ones)
 * when there is no recent price, e.g. before launch or if sampling stopped.
 */
export async function recomputeThresholds(q: Queryable, cfg: Config, nowSec = Math.floor(Date.now() / 1000)): Promise<Thresholds | null> {
  const recent = await q.query(`SELECT 1 FROM token_prices WHERE ts > to_timestamp($1) LIMIT 1`, [nowSec - 2 * 3600]);
  if (recent.rows.length === 0) return null;
  const { rows } = await q.query(
    `SELECT AVG(usd_1e18)::NUMERIC(78,0) AS avg, COUNT(*) AS n FROM token_prices WHERE ts > to_timestamp($1)`,
    [nowSec - cfg.TIER_PRICE_DAYS * 86400],
  );
  const price = big(rows[0]?.avg);
  if (price <= 0n) return null;
  const next: Thresholds = {
    holder: tokensFor(cfg.TIER_HOLDER_USD, price),
    pro: tokensFor(cfg.TIER_PRO_USD, price),
    elite: tokensFor(cfg.TIER_ELITE_USD, price),
    priceUsd1e18: price,
    computedAt: nowSec,
    samples: Number(rows[0]?.n ?? 0),
  };
  const old = await loadThresholds(q);
  const rose = old != null && (next.holder > old.current.holder || next.pro > old.current.pro || next.elite > old.current.elite);
  const stored = {
    current: ser(next),
    previous: rose ? ser(old!.current) : old?.previous ? ser(old.previous) : null,
    raisedAt: rose ? nowSec : (old?.raisedAt ?? null),
  };
  await q.query(`INSERT INTO kv (k, v) VALUES ('tiers', $1) ON CONFLICT (k) DO UPDATE SET v = $1`, [JSON.stringify(stored)]);
  return next;
}

/** Thresholds that apply now: inside the grace window after a rise, the lower of old and new. */
export function effective(s: Stored, cfg: Config, nowSec: number): Thresholds {
  if (!s.previous || s.raisedAt == null || nowSec - s.raisedAt > cfg.TIER_GRACE_DAYS * 86400) return s.current;
  const min = (a: bigint, b: bigint) => (a < b ? a : b);
  return {
    ...s.current,
    holder: min(s.current.holder, s.previous.holder),
    pro: min(s.current.pro, s.previous.pro),
    elite: min(s.current.elite, s.previous.elite),
  };
}

/** Lowest balance (whole tokens) the wallet held at any point in the window. */
export async function minBalance(q: Queryable, wallet: string, windowSec: number, nowSec = Math.floor(Date.now() / 1000)): Promise<bigint> {
  const w = wallet.toLowerCase();
  const start = nowSec - windowSec;
  // balance at the start of the window = last change before it (0 if none)
  const before = await q.query(
    `SELECT balance FROM token_balance_history WHERE wallet = $1 AND ts <= to_timestamp($2) ORDER BY ts DESC LIMIT 1`,
    [w, start],
  );
  const inWindow = await q.query(
    `SELECT MIN(balance) AS m, COUNT(*) AS n FROM token_balance_history WHERE wallet = $1 AND ts > to_timestamp($2)`,
    [w, start],
  );
  let low = big(before.rows[0]?.balance);
  if (Number(inWindow.rows[0]?.n ?? 0) > 0) {
    const m = big(inWindow.rows[0]?.m);
    if (m < low) low = m;
  }
  return low / ONE;
}

export interface TierStatus {
  tier: TierId;
  perks: TierPerks;
  heldTokens: bigint; // lowest balance over the hold window, whole tokens
  thresholds: Thresholds | null;
  next: { tier: TierId; tokensMore: bigint } | null;
}

export function tierFromBalance(held: bigint, t: Thresholds | null): TierId {
  if (!t) return "none";
  if (held >= t.elite) return "elite";
  if (held >= t.pro) return "pro";
  if (held >= t.holder) return "holder";
  return "none";
}

export async function tierOf(q: Queryable, cfg: Config, wallet: string, nowSec = Math.floor(Date.now() / 1000)): Promise<TierStatus> {
  const stored = await loadThresholds(q);
  const t = stored ? effective(stored, cfg, nowSec) : null;
  const held = await minBalance(q, wallet, cfg.TIER_HOLD_HOURS * 3600, nowSec);
  const tier = tierFromBalance(held, t);
  let next: TierStatus["next"] = null;
  if (t && tier !== "elite") {
    const nt = TIER_ORDER[TIER_ORDER.indexOf(tier) + 1] as Exclude<TierId, "none">;
    next = { tier: nt, tokensMore: t[nt] - held };
  }
  return { tier, perks: PERKS[tier], heldTokens: held, thresholds: t, next };
}

export const atLeast = (a: TierId, b: TierId) => TIER_ORDER.indexOf(a) >= TIER_ORDER.indexOf(b);

/** Per-wallet cache so the request path does not hit the database on every call. */
export function cachedTierLookup(fn: (wallet: string) => Promise<TierStatus>, ttlMs = 60_000) {
  const cache = new Map<string, { v: TierStatus; at: number }>();
  return async (wallet: string): Promise<TierStatus> => {
    const k = wallet.toLowerCase();
    const hit = cache.get(k);
    if (hit && Date.now() - hit.at < ttlMs) return hit.v;
    const v = await fn(k);
    cache.set(k, { v, at: Date.now() });
    if (cache.size > 50_000) cache.clear();
    return v;
  };
}
