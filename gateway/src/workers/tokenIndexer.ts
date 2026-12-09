import { parseAbi, type Address, type Hex } from "viem";
import type { Config } from "../config.ts";
import { big, type Db } from "../db.ts";
import type { Pub } from "../chain.ts";

const transferAbi = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
export const stakingAbi = parseAbi([
  "event Staked(address indexed account, uint256 amount, uint256 newStake)",
  "event UnstakeRequested(address indexed account, uint256 amount, uint256 newStake, uint64 readyAt)",
  "event Restaked(address indexed account, uint256 amount, uint256 newStake)",
  "function staked(address) view returns (uint256)",
  "function totalStaked() view returns (uint256)",
]);
const ZERO = "0x0000000000000000000000000000000000000000";

export interface TransferLog {
  from: string;
  to: string;
  value: bigint;
  ts: number; // unix seconds of the block
}

/** A staking event: the account's stake right after it. */
export interface StakeLog {
  account: string;
  newStake: bigint;
  ts: number;
}

export type TokenEvent = ({ kind: "transfer" } & TransferLog) | ({ kind: "stake" } & StakeLog);

/** Kept for callers that only have transfers. */
export async function applyTransfers(db: Db, logs: TransferLog[], cursor?: bigint, stakingAddress?: string): Promise<void> {
  return applyTokenEvents(db, logs.map((l) => ({ kind: "transfer" as const, ...l })), cursor, stakingAddress);
}

/**
 * Apply events in chain order. A wallet's holding = its balance + what it has staked; history
 * keeps one row per wallet per block time (the last value), so the stake's own transfer never
 * looks like a sale. The staking contract itself is not a holder: its balance is its stakers'.
 * When `cursor` is given it is saved in the same transaction, so a crash can never apply a block twice.
 */
export async function applyTokenEvents(db: Db, events: TokenEvent[], cursor?: bigint, stakingAddress?: string): Promise<void> {
  if (events.length === 0 && cursor == null) return;
  const skip = new Set([ZERO, (stakingAddress ?? ZERO).toLowerCase()]);
  await db.tx(async (q) => {
    const record = async (wallet: string, ts: number, row: Record<string, unknown>) => {
      await q.query(
        `INSERT INTO token_balance_history (wallet, ts, balance) VALUES ($1, to_timestamp($2), $3)
         ON CONFLICT (wallet, ts) DO UPDATE SET balance = EXCLUDED.balance`,
        [wallet, ts, (big(row.balance) + big(row.staked)).toString()],
      );
    };
    for (const e of events) {
      if (e.kind === "stake") {
        const wallet = e.account.toLowerCase();
        const { rows } = await q.query(
          `INSERT INTO token_balances (wallet, balance, staked) VALUES ($1, 0, $2)
           ON CONFLICT (wallet) DO UPDATE SET staked = $2 RETURNING balance, staked`,
          [wallet, e.newStake.toString()],
        );
        await record(wallet, e.ts, rows[0]!);
        continue;
      }
      for (const [wallet, delta] of [
        [e.from.toLowerCase(), -e.value],
        [e.to.toLowerCase(), e.value],
      ] as const) {
        if (skip.has(wallet) || delta === 0n) continue;
        const { rows } = await q.query(
          `INSERT INTO token_balances (wallet, balance) VALUES ($1, $2)
           ON CONFLICT (wallet) DO UPDATE SET balance = token_balances.balance + $2 RETURNING balance, staked`,
          [wallet, delta.toString()],
        );
        await record(wallet, e.ts, rows[0]!);
      }
    }
    if (cursor != null) {
      await q.query(`INSERT INTO kv (k, v) VALUES ('token.block', $1) ON CONFLICT (k) DO UPDATE SET v = $1`, [cursor.toString()]);
    }
  });
}

/** Where to start: TOKEN_START_BLOCK if set, otherwise the launch block Montra reports. */
export async function resolveStartBlock(cfg: Config, fetchFn: typeof fetch = fetch): Promise<bigint | null> {
  if (cfg.TOKEN_START_BLOCK != null) return cfg.TOKEN_START_BLOCK;
  if (!cfg.TOKEN_ADDRESS) return null;
  const res = await fetchFn(`https://api.montramarkets.xyz/api/tokens/${cfg.TOKEN_ADDRESS}`);
  if (!res.ok) throw new Error(`montra ${res.status}`);
  const b = (await res.json()) as { launchBlock?: number | string };
  return b.launchBlock != null ? BigInt(b.launchBlock) : null;
}

/**
 * Holdings include stakes, so they must be read from the same blocks as transfers. If the
 * staking address is set (or changed) after indexing began, rebuild everything from the launch.
 */
export async function resetIfStakingChanged(db: Db, cfg: Config): Promise<boolean> {
  const want = (cfg.STAKING_ADDRESS ?? "").toLowerCase();
  const { rows } = await db.query(`SELECT v FROM kv WHERE k = 'token.staking'`);
  const have = rows[0] ? String(rows[0].v) : "";
  if (rows[0] && have === want) return false;
  const reset = have !== want; // indexed so far without (or with another) staking contract
  await db.tx(async (q) => {
    if (reset) {
      await q.query(`DELETE FROM token_balance_history`);
      await q.query(`DELETE FROM token_balances`);
      await q.query(`DELETE FROM kv WHERE k = 'token.block'`);
    }
    await q.query(`INSERT INTO kv (k, v) VALUES ('token.staking', $1) ON CONFLICT (k) DO UPDATE SET v = $1`, [want]);
  });
  if (reset) console.warn(`[token-transfers] staking address changed; re-indexing holdings from the launch block`);
  return reset;
}

/** One pass over confirmed blocks after the cursor. Safe to rerun: each chunk and its cursor commit together. */
export async function indexTokenTransfers(db: Db, cfg: Config, pub: Pub, chunk = 2_000n): Promise<number> {
  if (!cfg.TOKEN_ADDRESS) return 0;
  await resetIfStakingChanged(db, cfg);
  const head = (await pub.getBlockNumber()) - BigInt(cfg.CONFIRMATIONS);
  const cur = await db.query(`SELECT v FROM kv WHERE k = 'token.block'`);
  let from: bigint;
  if (cur.rows[0]) from = BigInt(String(cur.rows[0].v)) + 1n;
  else {
    const start = await resolveStartBlock(cfg);
    if (start == null) throw new Error("cannot find the token's launch block; set TOKEN_START_BLOCK");
    from = start;
  }
  let applied = 0;
  const blockTs = new Map<bigint, number>();
  const tsOf = async (n: bigint) => {
    let ts = blockTs.get(n);
    if (ts == null) {
      ts = Number((await pub.getBlock({ blockNumber: n })).timestamp);
      blockTs.set(n, ts);
    }
    return ts;
  };
  while (from <= head) {
    const to = from + chunk - 1n < head ? from + chunk - 1n : head;
    const transfers = await pub.getContractEvents({ address: cfg.TOKEN_ADDRESS as Address, abi: transferAbi, eventName: "Transfer", fromBlock: from, toBlock: to });
    const stakes = cfg.STAKING_ADDRESS
      ? await pub.getContractEvents({ address: cfg.STAKING_ADDRESS as Address, abi: stakingAbi, fromBlock: from, toBlock: to })
      : [];
    const ordered = [...transfers, ...stakes].sort((a, b) =>
      a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1,
    );
    const out: TokenEvent[] = [];
    for (const l of ordered) {
      const ts = await tsOf(l.blockNumber);
      if (l.eventName === "Transfer") {
        const a = l.args as { from: Hex; to: Hex; value: bigint };
        out.push({ kind: "transfer", from: a.from, to: a.to, value: a.value, ts });
      } else {
        const a = l.args as { account: Hex; newStake: bigint };
        out.push({ kind: "stake", account: a.account, newStake: a.newStake, ts });
      }
    }
    await applyTokenEvents(db, out, to, cfg.STAKING_ADDRESS);
    applied += out.length;
    from = to + 1n;
    if (blockTs.size > 10_000) blockTs.clear();
  }
  return applied;
}

export async function stakedOf(db: Db, wallet: string): Promise<bigint> {
  const { rows } = await db.query(`SELECT staked FROM token_balances WHERE wallet = $1`, [wallet.toLowerCase()]);
  return big(rows[0]?.staked);
}

export async function balanceOf(db: Db, wallet: string): Promise<bigint> {
  const { rows } = await db.query(`SELECT balance FROM token_balances WHERE wallet = $1`, [wallet.toLowerCase()]);
  return big(rows[0]?.balance);
}
