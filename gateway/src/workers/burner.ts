import { randomBytes } from "node:crypto";
import type { Address, Hex } from "viem";
import { keccak256, parseAbiItem, toHex } from "viem";
import type { Config } from "../config.ts";
import { big, type Db } from "../db.ts";
import { creditsAbi, type clients } from "../chain.ts";

const burnedEvent = parseAbiItem("event Burned(uint256 amount, bytes32 indexed batchId)");
/** A sent burn that is neither mined nor visible after this long is treated as dropped and sent again. */
const RESEND_AFTER_MS = 15 * 60_000;

/** Token units released by settled jobs and not yet claimed by a burn batch. */
export async function pendingBurn(db: Db): Promise<{ units: bigint }> {
  const { rows } = await db.query(`SELECT COALESCE(SUM(burn_units), 0) AS units FROM ledger WHERE kind = 'settle' AND burn_batch IS NULL`);
  return { units: big(rows[0]?.units) };
}

interface BurnRow {
  batch_id: string;
  units: string;
  tx_hash: string | null;
  from_block: string | null;
  created_at: string;
}

/**
 * Burn released token units onchain. Each batch claims its ledger rows first and stays 'pending'
 * until its tx is confirmed; a pending batch left by a crash is finished (found onchain) or sent
 * again only once it is clear the earlier tx is gone. Without a chain client nothing is claimed.
 * Returns the units burned by this call.
 */
export async function burnBatch(db: Db, cfg: Config, c: ReturnType<typeof clients> | null, nowMs = Date.now()): Promise<bigint> {
  if (!c?.operator || !cfg.CREDITS_ADDRESS) return 0n;
  const credits = cfg.CREDITS_ADDRESS as Address;

  let b = (await db.query(`SELECT * FROM burns WHERE state = 'pending' ORDER BY created_at LIMIT 1`)).rows[0] as unknown as BurnRow | undefined;

  if (b) {
    // 1. Did an earlier attempt land?
    if (b.tx_hash) {
      const rc = await c.pub.getTransactionReceipt({ hash: b.tx_hash as Hex }).catch(() => null);
      if (rc?.status === "success") return finish(db, b, b.tx_hash);
      if (rc?.status === "reverted") b.tx_hash = null; // send again below
    }
    const logs = await c.pub.getLogs({
      address: credits,
      event: burnedEvent,
      args: { batchId: b.batch_id as Hex },
      fromBlock: b.from_block != null ? BigInt(b.from_block) : 0n,
    });
    if (logs.length) return finish(db, b, logs[0]!.transactionHash);
    // Sent, not mined, not reverted: wait before sending again, it may still be in the mempool.
    if (b.tx_hash && nowMs - new Date(b.created_at).getTime() < RESEND_AFTER_MS) return 0n;
  } else {
    // 2. Claim unburned settle rows into a new batch, no more than the contract's daily cap allows
    //    (a batch over the cap would revert every run); the rest waits for the next UTC day.
    const room = (await c.pub.readContract({ address: credits, abi: creditsAbi, functionName: "burnRoomToday" })) as bigint;
    if (room === 0n) return 0n;
    const fromBlock = await c.pub.getBlockNumber();
    const batchId = keccak256(toHex(`burn:${randomBytes(16).toString("hex")}`));
    b = await db.tx(async (q) => {
      const { rows } = await q.query(
        `UPDATE ledger SET burn_batch = $1 WHERE id IN (
           SELECT id FROM (
             SELECT id, SUM(burn_units) OVER (ORDER BY id) AS upto FROM ledger
             WHERE kind = 'settle' AND burn_batch IS NULL AND burn_units > 0
           ) t WHERE upto <= $2
         ) RETURNING burn_units`,
        [batchId, room.toString()],
      );
      const units = rows.reduce((s, r) => s + big(r.burn_units), 0n);
      if (units === 0n) return undefined;
      const ins = await q.query(
        `INSERT INTO burns (batch_id, units, ledger_upto, tx_hash, state, from_block) VALUES ($1,$2,0,NULL,'pending',$3) RETURNING *`,
        [batchId, units.toString(), fromBlock.toString()],
      );
      return ins.rows[0] as unknown as BurnRow;
    });
    if (!b) return 0n;
  }

  // 3. Send, record the hash at once, then wait for it.
  const hash = await c.operator.writeContract({
    address: credits,
    abi: creditsAbi,
    functionName: "burnUsed",
    args: [big(b.units), b.batch_id as Hex],
    chain: c.operator.chain,
    account: c.operator.account!,
  });
  await db.query(`UPDATE burns SET tx_hash = $2, created_at = to_timestamp($3 / 1000.0) WHERE batch_id = $1`, [b.batch_id, hash, nowMs]);
  const rc = await c.pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") {
    await db.query(`UPDATE burns SET tx_hash = NULL WHERE batch_id = $1`, [b.batch_id]);
    throw new Error(`burn tx reverted ${hash}`);
  }
  return finish(db, b, hash);
}

async function finish(db: Db, b: BurnRow, hash: string): Promise<bigint> {
  await db.query(`UPDATE burns SET state = 'done', tx_hash = $2 WHERE batch_id = $1`, [b.batch_id, hash]);
  return big(b.units);
}
