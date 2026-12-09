import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { keccak256, parseAbiItem, toHex, type Address, type Hex } from "viem";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { receiptsAbi, type clients } from "../chain.ts";

/** Leaf layout, matching UsageReceipts.sol: abi.encode(jobId, account, model, units, costMicroUsd, finishedAt). */
export const LEAF_TYPES = ["bytes32", "address", "bytes32", "uint256", "uint256", "uint64"];

const sealedEvent = parseAbiItem("event Sealed(uint256 indexed hour, bytes32 root, uint32 count)");
const ZERO_ROOT = "0x" + "0".repeat(64);

export async function buildHourTree(db: Db, hour: number) {
  const { rows } = await db.query(
    `SELECT j.id, u.wallet, j.model, j.cost_micro, j.paid_with, extract(epoch from j.finished_at)::bigint AS fin
     FROM jobs j JOIN users u ON u.id = j.user_id
     WHERE j.status = 'done' AND j.finished_at >= to_timestamp($1) AND j.finished_at < to_timestamp($2)
     ORDER BY j.id`,
    [hour * 3600, (hour + 1) * 3600],
  );
  if (rows.length === 0) return null;
  const values = rows.map((r) => [
    String(r.id),
    String(r.wallet),
    keccak256(toHex(String(r.model))),
    "1",
    r.paid_with === "free" ? "0" : String(r.cost_micro),
    String(r.fin),
  ]);
  return StandardMerkleTree.of(values, LEAF_TYPES);
}

/**
 * Hours whose root was stored while no receipts contract or operator was configured (before the
 * contracts were deployed, or during a misconfiguration) are put onchain once one is. The stored
 * root is the one proofs are served from, so that is the root sealed. At most `limit` per run.
 */
export async function catchUpSeals(db: Db, cfg: Config, c: ReturnType<typeof clients> | null, limit = 24): Promise<number[]> {
  if (!c?.operator || !cfg.RECEIPTS_ADDRESS) return [];
  const address = cfg.RECEIPTS_ADDRESS as Address;
  const { rows } = await db.query(`SELECT hour, root, count FROM receipts WHERE tx_hash IS NULL ORDER BY hour LIMIT $1`, [limit]);
  const done: number[] = [];
  for (const r of rows) {
    const hour = Number(r.hour);
    const root = String(r.root);
    const [onchainRoot] = await c.pub.readContract({ address, abi: receiptsAbi, functionName: "seals", args: [BigInt(hour)] });
    let txHash: Hex | null;
    if (onchainRoot.toLowerCase() !== ZERO_ROOT) {
      if (onchainRoot.toLowerCase() !== root.toLowerCase()) {
        console.error(`[receipts] hour ${hour} is sealed onchain with another root (${onchainRoot}); ours stays offchain`);
        continue;
      }
      txHash = await sealTx(c, address, hour);
      if (!txHash) continue; // sealed, but the transaction is out of the node's log range; try again later
    } else {
      txHash = await c.operator.writeContract({ address, abi: receiptsAbi, functionName: "seal", args: [BigInt(hour), root as Hex, Number(r.count)] });
      const rc = await c.pub.waitForTransactionReceipt({ hash: txHash });
      if (rc.status !== "success") throw new Error(`late seal of hour ${hour} reverted (${txHash})`);
    }
    await db.query(`UPDATE receipts SET tx_hash = $2 WHERE hour = $1 AND tx_hash IS NULL`, [hour, txHash]);
    done.push(hour);
  }
  if (done.length) console.log(`[receipts] sealed ${done.length} earlier hour(s) onchain: ${done.join(", ")}`);
  return done;
}

/** Seal every finished hour since the cursor. Hours with no jobs are skipped. */
export async function sealHours(db: Db, cfg: Config, c: ReturnType<typeof clients> | null, nowSec = Math.floor(Date.now() / 1000)): Promise<number[]> {
  await catchUpSeals(db, cfg, c);
  const current = Math.floor(nowSec / 3600);
  const cur = await db.query(`SELECT v FROM kv WHERE k = 'receipts.hour'`);
  let hour = cur.rows[0] ? Number(cur.rows[0].v) + 1 : current - 1;
  const sealed: number[] = [];
  for (; hour < current; hour++) {
    const tree = await buildHourTree(db, hour);
    if (tree) {
      let txHash: Hex | null = null;
      if (c?.operator && cfg.RECEIPTS_ADDRESS) {
        const address = cfg.RECEIPTS_ADDRESS as Address;
        // A seal sent by an earlier run that stopped before storing its row (a crash, or a receipt
        // wait that timed out) cannot be sent again: the contract reverts AlreadySealed, and this
        // loop would retry that hour forever. Adopt it when it is our root.
        const [onchainRoot] = await c.pub.readContract({ address, abi: receiptsAbi, functionName: "seals", args: [BigInt(hour)] });
        if (onchainRoot.toLowerCase() !== ZERO_ROOT) {
          if (onchainRoot.toLowerCase() !== tree.root.toLowerCase()) {
            console.error(`[receipts] hour ${hour} is sealed onchain with another root (${onchainRoot}); not storing ours`);
            await db.query(`INSERT INTO kv (k, v) VALUES ('receipts.hour', $1) ON CONFLICT (k) DO UPDATE SET v = $1`, [String(hour)]);
            continue;
          }
          txHash = await sealTx(c, address, hour);
        } else {
          txHash = await c.operator.writeContract({
            address,
            abi: receiptsAbi,
            functionName: "seal",
            args: [BigInt(hour), tree.root as Hex, tree.length],
          });
          const rc = await c.pub.waitForTransactionReceipt({ hash: txHash });
          if (rc.status !== "success") throw new Error(`seal of hour ${hour} reverted (${txHash})`);
        }
      }
      await db.query(
        `INSERT INTO receipts (hour, root, count, tree, tx_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (hour) DO NOTHING`,
        [hour, tree.root, tree.length, JSON.stringify(tree.dump()), txHash],
      );
      sealed.push(hour);
    }
    await db.query(`INSERT INTO kv (k, v) VALUES ('receipts.hour', $1) ON CONFLICT (k) DO UPDATE SET v = $1`, [String(hour)]);
  }
  return sealed;
}

/** The transaction that sealed `hour`, from recent logs (null if the node cannot search that far). */
async function sealTx(c: ReturnType<typeof clients>, address: Address, hour: number): Promise<Hex | null> {
  try {
    const head = await c.pub.getBlockNumber();
    const logs = await c.pub.getLogs({ address, event: sealedEvent, args: { hour: BigInt(hour) }, fromBlock: head > 10_000n ? head - 10_000n : 0n });
    return logs[0]?.transactionHash ?? null;
  } catch {
    return null;
  }
}

/** Proof for one of `userId`'s jobs (the leaf holds the wallet, so nobody else may read it). */
export async function receiptProof(db: Db, jobId: string, userId: number) {
  const j = await db.query(`SELECT finished_at FROM jobs WHERE id = $1 AND user_id = $2 AND status = 'done'`, [jobId, userId]);
  if (!j.rows[0]) return null;
  const hour = Math.floor(new Date(String(j.rows[0].finished_at)).getTime() / 3_600_000);
  const r = await db.query(`SELECT root, tree, tx_hash FROM receipts WHERE hour = $1`, [hour]);
  if (!r.rows[0]) return { hour, sealed: false as const };
  const dump = typeof r.rows[0].tree === "string" ? JSON.parse(r.rows[0].tree) : r.rows[0].tree;
  const tree = StandardMerkleTree.load(dump);
  for (const [i, v] of tree.entries()) {
    if (String(v[0]).toLowerCase() === jobId.toLowerCase()) {
      return { hour, sealed: true as const, root: String(r.rows[0].root), txHash: r.rows[0].tx_hash ?? null, leaf: v, proof: tree.getProof(i) };
    }
  }
  return { hour, sealed: false as const };
}
