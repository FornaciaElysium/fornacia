import { randomBytes } from "node:crypto";
import { big, type Db, type Queryable } from "./db.ts";

export class InsufficientCredits extends Error {
  constructor(public needed: bigint, public available: bigint) {
    super(`insufficient credits: need ${needed}, have ${available}`);
  }
}

export interface User {
  id: number;
  wallet: string;
  depositTag: string;
}

export interface Balance {
  stableMicro: bigint;
  tokenMicro: bigint;
  tokenUnits: bigint;
  /** Stake credit: daily credits for stakers, spent first. */
  yieldMicro: bigint;
  totalMicro: bigint;
}

export async function ensureUser(q: Queryable, wallet: string): Promise<User> {
  const w = wallet.toLowerCase();
  const tag = "0x" + randomBytes(32).toString("hex");
  await q.query(`INSERT INTO users (wallet, deposit_tag) VALUES ($1, $2) ON CONFLICT (wallet) DO NOTHING`, [w, tag]);
  const { rows } = await q.query<{ id: number; wallet: string; deposit_tag: string }>(
    `SELECT id, wallet, deposit_tag FROM users WHERE wallet = $1`,
    [w],
  );
  const u = rows[0]!;
  await q.query(`INSERT INTO balances (user_id) VALUES ($1) ON CONFLICT DO NOTHING`, [u.id]);
  return { id: Number(u.id), wallet: u.wallet, depositTag: u.deposit_tag };
}

export async function userByTag(q: Queryable, tag: string): Promise<User | null> {
  const { rows } = await q.query<{ id: number; wallet: string; deposit_tag: string }>(
    `SELECT id, wallet, deposit_tag FROM users WHERE deposit_tag = $1`,
    [tag.toLowerCase()],
  );
  const u = rows[0];
  return u ? { id: Number(u.id), wallet: u.wallet, depositTag: u.deposit_tag } : null;
}

export async function getBalance(q: Queryable, userId: number): Promise<Balance> {
  const { rows } = await q.query(`SELECT stable_micro, token_micro, token_units, yield_micro FROM balances WHERE user_id = $1`, [userId]);
  const r = rows[0] ?? {};
  const stableMicro = big(r.stable_micro);
  const tokenMicro = big(r.token_micro);
  const yieldMicro = big(r.yield_micro);
  return { stableMicro, tokenMicro, tokenUnits: big(r.token_units), yieldMicro, totalMicro: stableMicro + tokenMicro + yieldMicro };
}

/**
 * Add credits. Idempotent on (kind, ref). Returns false if already applied.
 * `tokenUnits` > 0 means the credits were bought with the project token and go to the token bucket.
 */
export async function credit(
  db: Db,
  userId: number,
  kind: "deposit" | "adjust",
  ref: string,
  micro: bigint,
  tokenUnits = 0n,
  meta: Record<string, unknown> = {},
): Promise<boolean> {
  if (micro <= 0n) throw new Error("credit must be positive");
  return db.tx(async (q) => {
    const ins = await q.query(
      `INSERT INTO ledger (user_id, kind, ref, delta_micro, meta) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (kind, ref) DO NOTHING RETURNING id`,
      [userId, kind, ref, micro.toString(), JSON.stringify(meta)],
    );
    if (ins.rows.length === 0) return false;
    if (tokenUnits > 0n) {
      await q.query(
        `UPDATE balances SET token_micro = token_micro + $2, token_units = token_units + $3 WHERE user_id = $1`,
        [userId, micro.toString(), tokenUnits.toString()],
      );
    } else {
      await q.query(`UPDATE balances SET stable_micro = stable_micro + $2 WHERE user_id = $1`, [userId, micro.toString()]);
    }
    return true;
  });
}

export interface Charge {
  yieldMicro: bigint;
  tokenMicro: bigint;
  burnUnits: bigint;
}

/**
 * Take `micro` credits: stake credit first (use it or it caps out), then the token bucket, then
 * stable. The token units behind the token part are only released for burning when the job
 * settles (see settle), so failed jobs restore them.
 */
export async function charge(q: Queryable, userId: number, ref: string, micro: bigint): Promise<Charge> {
  const { rows } = await q.query(
    `SELECT stable_micro, token_micro, token_units, yield_micro FROM balances WHERE user_id = $1 FOR UPDATE`,
    [userId],
  );
  const r = rows[0];
  if (!r) throw new InsufficientCredits(micro, 0n);
  const stable = big(r.stable_micro);
  const tMicro = big(r.token_micro);
  const tUnits = big(r.token_units);
  const yMicro = big(r.yield_micro);
  if (stable + tMicro + yMicro < micro) throw new InsufficientCredits(micro, stable + tMicro + yMicro);

  const fromYield = micro < yMicro ? micro : yMicro;
  const rest = micro - fromYield;
  const fromToken = rest < tMicro ? rest : tMicro;
  // last spender of the bucket takes all remaining units (no dust left behind)
  const burnUnits = fromToken === 0n ? 0n : fromToken === tMicro ? tUnits : (tUnits * fromToken) / tMicro;
  const fromStable = rest - fromToken;

  await q.query(
    `UPDATE balances SET stable_micro = stable_micro - $2, token_micro = token_micro - $3, token_units = token_units - $4,
       yield_micro = yield_micro - $5
     WHERE user_id = $1`,
    [userId, fromStable.toString(), fromToken.toString(), burnUnits.toString(), fromYield.toString()],
  );
  await q.query(
    `INSERT INTO ledger (user_id, kind, ref, delta_micro, meta) VALUES ($1,'charge',$2,$3,$4)`,
    [
      userId,
      ref,
      (-micro).toString(),
      JSON.stringify({ fromYield: fromYield.toString(), fromToken: fromToken.toString(), burnUnits: burnUnits.toString() }),
    ],
  );
  return { yieldMicro: fromYield, tokenMicro: fromToken, burnUnits };
}

/**
 * Grant stake credit for `day`. Idempotent per (day, user). Unused yield piles up to `capMicro`.
 */
export async function grantYield(q: Queryable, userId: number, day: number, micro: bigint, capMicro: bigint): Promise<boolean> {
  if (micro <= 0n) return false;
  const ins = await q.query(
    `INSERT INTO ledger (user_id, kind, ref, delta_micro) VALUES ($1,'yield',$2,$3)
     ON CONFLICT (kind, ref) DO NOTHING RETURNING id`,
    [userId, `yield:${day}:${userId}`, micro.toString()],
  );
  if (ins.rows.length === 0) return false;
  await q.query(`UPDATE balances SET yield_micro = LEAST(yield_micro + $2, GREATEST($3, yield_micro)) WHERE user_id = $1`, [
    userId,
    micro.toString(),
    capMicro.toString(),
  ]);
  return true;
}

/** Undo a charge (job failed). Restores both buckets exactly. */
export async function refundCharge(q: Queryable, userId: number, ref: string, micro: bigint, c: Charge): Promise<boolean> {
  const ins = await q.query(
    `INSERT INTO ledger (user_id, kind, ref, delta_micro) VALUES ($1,'refund',$2,$3)
     ON CONFLICT (kind, ref) DO NOTHING RETURNING id`,
    [userId, ref, micro.toString()],
  );
  if (ins.rows.length === 0) return false;
  await q.query(
    `UPDATE balances SET stable_micro = stable_micro + $2, token_micro = token_micro + $3, token_units = token_units + $4,
       yield_micro = yield_micro + $5
     WHERE user_id = $1`,
    [userId, (micro - c.tokenMicro - c.yieldMicro).toString(), c.tokenMicro.toString(), c.burnUnits.toString(), c.yieldMicro.toString()],
  );
  return true;
}

/** Job finished: release its token units for the next burn batch. */
export async function settle(q: Queryable, userId: number, ref: string, burnUnits: bigint): Promise<void> {
  await q.query(
    `INSERT INTO ledger (user_id, kind, ref, delta_micro, burn_units) VALUES ($1,'settle',$2,0,$3)
     ON CONFLICT (kind, ref) DO NOTHING`,
    [userId, ref, burnUnits.toString()],
  );
}
