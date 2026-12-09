import type { Address, Hex } from "viem";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { credit, ensureUser, userByTag } from "../ledger.ts";
import { creditsAbi, FEED_HYPE, FEED_TOKEN, oracleAbi, type Pub } from "../chain.ts";

export const NATIVE = "0x0000000000000000000000000000000000000000";
const ZERO32 = "0x" + "0".repeat(64);

export interface PricedAsset {
  decimals: number;
  /** USD per whole unit, 18 decimals. */
  price1e18: bigint;
  isProjectToken: boolean;
}

/** Credits (micro-USD) for a deposit, bonuses included. Pure, so it is unit-tested. */
export function depositCredits(cfg: Config, amount: bigint, a: PricedAsset): bigint {
  const usdMicro = (amount * a.price1e18) / 10n ** BigInt(a.decimals) / 10n ** 12n;
  const bonus = BigInt(cfg.CREDIT_BONUS_BPS + (a.isProjectToken ? cfg.TOKEN_PAY_BONUS_BPS : 0));
  return (usdMicro * (10_000n + bonus)) / 10_000n;
}

export interface DepositLog {
  txHash: Hex;
  logIndex: number;
  blockNumber: bigint;
  payer: Address;
  asset: Address;
  amount: bigint;
  account: Hex;
}

/** Book one deposit. Idempotent: replays of the same log do nothing. */
export async function bookDeposit(db: Db, cfg: Config, log: DepositLog, priced: PricedAsset): Promise<boolean> {
  const user =
    (log.account !== ZERO32 ? await userByTag(db, log.account) : null) ?? (await ensureUser(db, log.payer));
  const micro = depositCredits(cfg, log.amount, priced);
  if (micro <= 0n) return false;
  const ref = `${log.txHash}:${log.logIndex}`;
  await db.query(
    `INSERT INTO deposits (tx_hash, log_index, block_number, payer, asset, amount, account, user_id, usd_micro)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING`,
    [log.txHash, log.logIndex, log.blockNumber.toString(), log.payer.toLowerCase(), log.asset.toLowerCase(), log.amount.toString(), log.account, user.id, micro.toString()],
  );
  return credit(db, user.id, "deposit", ref, micro, priced.isProjectToken ? log.amount : 0n, {
    asset: log.asset.toLowerCase(),
    amount: log.amount.toString(),
  });
}

/** One indexing pass: confirmed blocks after the cursor, in chunks. */
export async function indexDeposits(db: Db, cfg: Config, pub: Pub, chunk = 2_000n): Promise<number> {
  if (!cfg.CREDITS_ADDRESS) return 0;
  const head = (await pub.getBlockNumber()) - BigInt(cfg.CONFIRMATIONS);
  const cur = await db.query(`SELECT v FROM kv WHERE k = 'indexer.block'`);
  let from = cur.rows[0] ? BigInt(String(cur.rows[0].v)) + 1n : head; // first run starts at head
  let booked = 0;
  while (from <= head) {
    const to = from + chunk - 1n < head ? from + chunk - 1n : head;
    const logs = await pub.getContractEvents({
      address: cfg.CREDITS_ADDRESS as Address,
      abi: creditsAbi,
      eventName: "Deposited",
      fromBlock: from,
      toBlock: to,
    });
    for (const l of logs) {
      const priced = await priceAsset(cfg, pub, l.args.asset!);
      if (!priced) continue; // unknown asset: ignore, never credit
      if (
        await bookDeposit(db, cfg, {
          txHash: l.transactionHash,
          logIndex: l.logIndex,
          blockNumber: l.blockNumber,
          payer: l.args.payer!,
          asset: l.args.asset!,
          amount: l.args.amount!,
          account: l.args.account!,
        }, priced)
      ) booked++;
    }
    await db.query(`INSERT INTO kv (k, v) VALUES ('indexer.block', $1) ON CONFLICT (k) DO UPDATE SET v = $1`, [to.toString()]);
    from = to + 1n;
  }
  return booked;
}

/** Throws if the oracle is stale, so the cursor does not move and the batch is retried. */
async function priceAsset(cfg: Config, pub: Pub, asset: Address): Promise<PricedAsset | null> {
  const a = asset.toLowerCase();
  const conservative = (id: Hex) =>
    pub.readContract({ address: cfg.ORACLE_ADDRESS as Address, abi: oracleAbi, functionName: "conservative", args: [id, cfg.TWAP_WINDOW_SEC] });
  if (a === NATIVE) return { decimals: 18, price1e18: await conservative(FEED_HYPE), isProjectToken: false };
  if (cfg.USDC_ADDRESS && a === cfg.USDC_ADDRESS.toLowerCase()) return { decimals: 6, price1e18: 10n ** 18n, isProjectToken: false };
  if (cfg.TOKEN_ADDRESS && a === cfg.TOKEN_ADDRESS.toLowerCase()) return { decimals: 18, price1e18: await conservative(FEED_TOKEN), isProjectToken: true };
  return null;
}
