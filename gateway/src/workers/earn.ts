import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { parseAbi, type Address, type Hex } from "viem";
import type { Config } from "../config.ts";
import { big, type Db, type Queryable } from "../db.ts";
import { effective, loadThresholds } from "../tiers.ts";
import type { clients } from "../chain.ts";

export const holderEarnAbi = parseAbi([
  "function active() view returns (bytes32 root, uint128 allocated, uint64 epoch)",
  "function pending() view returns (bytes32 root, uint128 allocated, uint64 epoch)",
  "function pendingLiveAt() view returns (uint64)",
  "function surplus() view returns (uint256)",
  "function claimed(address) view returns (uint256)",
  "function proposeRoot(uint64 epoch, bytes32 root, uint128 allocated)",
]);
const tokenHookAbi = parseAbi(["function hook() view returns (address)"]);

export const EARN_LEAF = ["address", "uint256"];
const ONE = 10n ** 18n;
const ZERO_ROOT = "0x" + "0".repeat(64);
const MIN_NEW_WEI = 10n ** 16n; // do not publish a root for less than 0.01 HYPE

/**
 * Each wallet's holding for Earn: the lowest of (balance + staked) over the window, in wei.
 * Wallets below `minWei` and excluded addresses (pools, protocol contracts) get nothing.
 */
export async function earnHoldings(q: Queryable, windowSec: number, nowSec: number, exclude: Set<string>, minWei: bigint): Promise<Map<string, bigint>> {
  const start = nowSec - windowSec;
  const { rows } = await q.query(
    `SELECT h.wallet,
            COALESCE((SELECT b.balance FROM token_balance_history b WHERE b.wallet = h.wallet AND b.ts <= to_timestamp($1)
                      ORDER BY b.ts DESC LIMIT 1), 0) AS at_start,
            (SELECT MIN(b.balance) FROM token_balance_history b WHERE b.wallet = h.wallet AND b.ts > to_timestamp($1)) AS low_in
       FROM token_balances h
      WHERE h.balance + h.staked > 0`,
    [start],
  );
  const out = new Map<string, bigint>();
  for (const r of rows) {
    const w = String(r.wallet);
    if (exclude.has(w)) continue;
    let low = big(r.at_start);
    if (r.low_in != null && big(r.low_in) < low) low = big(r.low_in);
    if (low >= minWei && low > 0n) out.set(w, low);
  }
  return out;
}

/** Add `amount` wei to the running totals in proportion to holdings. Rounds down; returns what was added. */
export function splitEarn(base: Map<string, bigint>, holdings: Map<string, bigint>, amount: bigint) {
  const alloc = new Map(base);
  const total = [...holdings.values()].reduce((a, b) => a + b, 0n);
  let added = 0n;
  if (total > 0n) {
    for (const [w, h] of holdings) {
      const share = (amount * h) / total;
      if (share === 0n) continue;
      alloc.set(w, (alloc.get(w) ?? 0n) + share);
      added += share;
    }
  }
  return { alloc, added };
}

export function earnTree(alloc: Map<string, bigint>) {
  const values = [...alloc.entries()].filter(([, v]) => v > 0n).map(([w, v]) => [w, v.toString()]);
  return StandardMerkleTree.of(values, EARN_LEAF);
}

/**
 * The allocation the chain has accepted: the stored epoch whose root is the contract's committed
 * one (pending, else active). Later epochs that never made it (failed or vetoed) are dropped.
 */
export async function committedAllocation(db: Db, committedRoot: string): Promise<{ epoch: number; alloc: Map<string, bigint> }> {
  if (committedRoot.toLowerCase() === ZERO_ROOT) {
    await db.query(`DELETE FROM earn_epochs`);
    return { epoch: 0, alloc: new Map() };
  }
  const { rows } = await db.query(`SELECT epoch, tree FROM earn_epochs WHERE lower(root) = $1 ORDER BY epoch DESC LIMIT 1`, [committedRoot.toLowerCase()]);
  const r = rows[0];
  if (!r) throw new Error(`committed Earn root ${committedRoot} is not in the database; refusing to publish`);
  await db.query(`DELETE FROM earn_epochs WHERE epoch > $1`, [r.epoch]);
  const tree = StandardMerkleTree.load(typeof r.tree === "string" ? JSON.parse(r.tree) : (r.tree as never));
  const alloc = new Map<string, bigint>();
  for (const [, v] of tree.entries()) alloc.set(String(v[0]).toLowerCase(), BigInt(String(v[1])));
  return { epoch: Number(r.epoch), alloc };
}

/** Addresses that hold tokens for others or for the protocol: they never earn. */
export async function earnExclusions(cfg: Config, pub: ReturnType<typeof clients>["pub"]): Promise<Set<string>> {
  const s = new Set<string>(
    [
      "0x0000000000000000000000000000000000000000",
      "0x0000000000000000000000000000000000000001",
      "0x000000000000000000000000000000000000dead",
      cfg.MONTRA_POOL_MANAGER,
      cfg.TOKEN_ADDRESS,
      cfg.STAKING_ADDRESS, // its stakers are counted one by one
      cfg.BUYBACK_ADDRESS,
      cfg.HOLDER_EARN_ADDRESS,
      cfg.FEE_SPLITTER_ADDRESS,
      cfg.CREDITS_ADDRESS,
      ...cfg.EARN_EXCLUDE.split(","),
    ]
      .filter((a): a is string => !!a && a.trim() !== "")
      .map((a) => a.trim().toLowerCase()),
  );
  if (cfg.TOKEN_ADDRESS) {
    const hook = await pub.readContract({ address: cfg.TOKEN_ADDRESS as Address, abi: tokenHookAbi, functionName: "hook" });
    s.add(hook.toLowerCase());
  }
  return s;
}

export interface EarnResult {
  epoch: number;
  root: Hex;
  added: bigint;
  allocated: bigint;
  holders: number;
  tx: Hex;
}

/**
 * Once a day: share the HYPE that arrived in HolderEarn since the last root among holders by their
 * 24h-lowest holding, then publish the new cumulative root. Returns null when there is nothing to do.
 */
export async function runEarnEpoch(db: Db, cfg: Config, chain: ReturnType<typeof clients>, nowSec = Math.floor(Date.now() / 1000)): Promise<EarnResult | null> {
  if (!cfg.HOLDER_EARN_ADDRESS || !cfg.TOKEN_ADDRESS || !chain.operator) return null;
  const he = { address: cfg.HOLDER_EARN_ADDRESS as Address, abi: holderEarnAbi } as const;
  const epoch = Math.floor(nowSec / 86_400);

  const [active, pending, liveAt, surplus] = await Promise.all([
    chain.pub.readContract({ ...he, functionName: "active" }),
    chain.pub.readContract({ ...he, functionName: "pending" }),
    chain.pub.readContract({ ...he, functionName: "pendingLiveAt" }),
    chain.pub.readContract({ ...he, functionName: "surplus" }),
  ]);
  const committed = liveAt !== 0n ? pending : active;
  if (Number(committed[2]) >= epoch) return null; // already published today
  if (surplus < MIN_NEW_WEI) return null;

  const stored = await loadThresholds(db);
  const t = stored ? effective(stored, cfg, nowSec) : null;
  if (!t) return null; // no market price yet, so no tier thresholds
  const minWei = t[cfg.EARN_MIN_TIER] * ONE;

  const base = await committedAllocation(db, committed[0]);
  const holdings = await earnHoldings(db, cfg.TIER_HOLD_HOURS * 3600, nowSec, await earnExclusions(cfg, chain.pub), minWei);
  if (holdings.size === 0) return null;
  const { alloc, added } = splitEarn(base.alloc, holdings, surplus);
  if (added === 0n) return null;
  const allocated = committed[1] + added;
  const tree = earnTree(alloc);
  const root = tree.root as Hex;

  // store first: if the transaction then fails, the next run drops this row (root not committed)
  await db.query(
    `INSERT INTO earn_epochs (epoch, root, allocated, added, holders, tree) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (epoch) DO UPDATE SET root=$2, allocated=$3, added=$4, holders=$5, tree=$6, tx=NULL`,
    [epoch, root, allocated.toString(), added.toString(), holdings.size, JSON.stringify(tree.dump())],
  );
  const hash = await chain.operator.writeContract({ ...he, functionName: "proposeRoot", args: [BigInt(epoch), root, allocated] });
  const rc = await chain.pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`proposeRoot reverted (${hash})`);
  await db.query(`UPDATE earn_epochs SET tx = $2 WHERE epoch = $1`, [epoch, hash]);
  return { epoch, root, added, allocated, holders: holdings.size, tx: hash };
}

/**
 * A wallet's allocation and proof under `liveRoot` (the contract's active root: claims only verify
 * against that one). Without it, the newest published epoch.
 */
export async function earnProof(db: Db, wallet: string, liveRoot?: string) {
  const { rows } = liveRoot
    ? await db.query(`SELECT epoch, root, tree FROM earn_epochs WHERE lower(root) = $1 ORDER BY epoch DESC LIMIT 1`, [liveRoot.toLowerCase()])
    : await db.query(`SELECT epoch, root, tree FROM earn_epochs WHERE tx IS NOT NULL ORDER BY epoch DESC LIMIT 1`);
  const r = rows[0];
  if (!r) return null;
  const tree = StandardMerkleTree.load(typeof r.tree === "string" ? JSON.parse(r.tree) : (r.tree as never));
  const w = wallet.toLowerCase();
  for (const [i, v] of tree.entries()) {
    if (String(v[0]).toLowerCase() === w) {
      return { epoch: Number(r.epoch), root: String(r.root), cumulative: BigInt(String(v[1])), proof: tree.getProof(i) };
    }
  }
  return { epoch: Number(r.epoch), root: String(r.root), cumulative: 0n, proof: [] as string[] };
}
