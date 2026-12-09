import { parseAbi, parseEther, type Address } from "viem";
import type { Config } from "../config.ts";
import type { clients } from "../chain.ts";

type Chain = ReturnType<typeof clients>;

const tokenAbi = parseAbi(["function hook() view returns (address)", "function poolId() view returns (bytes32)"]);
const hookAbi = parseAbi(["function pendingCreator(bytes32) view returns (uint256)", "function recipientOf(bytes32) view returns (address)"]);
const splitterAbi = parseAbi(["function harvest() returns (uint256)"]);
export const buybackAbi = parseAbi([
  "function buyback(uint128 amountIn, uint256 deadline) returns (uint256)",
  "function minAmountOut(uint128 amountIn) view returns (uint128)",
  "function maxPerCall() view returns (uint128)",
  "function dailyCap() view returns (uint128)",
  "function spentOnDay(uint256) view returns (uint256)",
  "function totalSpent() view returns (uint256)",
  "function totalBurned() view returns (uint256)",
]);

const MIN_HARVEST_WEI = 10n ** 16n; // 0.01 HYPE: below that the gas is not worth it

/** Move Montra creator fees through the FeeSplitter (to HolderEarn and the treasury). */
export async function harvestFees(cfg: Config, c: Chain): Promise<bigint | null> {
  if (!cfg.FEE_SPLITTER_ADDRESS || !cfg.TOKEN_ADDRESS || !c.operator) return null;
  const token = cfg.TOKEN_ADDRESS as Address;
  const [hook, poolId] = await Promise.all([
    c.pub.readContract({ address: token, abi: tokenAbi, functionName: "hook" }),
    c.pub.readContract({ address: token, abi: tokenAbi, functionName: "poolId" }),
  ]);
  // Only when the creator has pointed the fees at the splitter; otherwise they are the creator's.
  const recipient = await c.pub.readContract({ address: hook, abi: hookAbi, functionName: "recipientOf", args: [poolId] });
  if (recipient.toLowerCase() !== cfg.FEE_SPLITTER_ADDRESS.toLowerCase()) return null;
  const waiting = await c.pub.readContract({ address: hook, abi: hookAbi, functionName: "pendingCreator", args: [poolId] });
  if (waiting < MIN_HARVEST_WEI) return null;
  const hash = await c.operator.writeContract({ address: cfg.FEE_SPLITTER_ADDRESS as Address, abi: splitterAbi, functionName: "harvest" });
  const rc = await c.pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`harvest reverted (${hash})`);
  return waiting;
}

/**
 * Spend one chunk of the BuybackBurner's HYPE on the token and burn it. The contract enforces
 * the oracle price guard; we simulate first, so a refused buy costs no gas.
 */
export async function runBuyback(cfg: Config, c: Chain, nowSec = Math.floor(Date.now() / 1000)): Promise<{ hypeIn: bigint; burned: bigint } | null> {
  if (!cfg.BUYBACK_ADDRESS || !c.operator) return null;
  const bb = { address: cfg.BUYBACK_ADDRESS as Address, abi: buybackAbi } as const;
  const [balance, perCall, cap, spent] = await Promise.all([
    c.pub.getBalance({ address: bb.address }),
    c.pub.readContract({ ...bb, functionName: "maxPerCall" }),
    c.pub.readContract({ ...bb, functionName: "dailyCap" }),
    c.pub.readContract({ ...bb, functionName: "spentOnDay", args: [BigInt(Math.floor(nowSec / 86_400))] }),
  ]);
  let amount = parseEther(String(cfg.BUYBACK_CHUNK_HYPE));
  for (const lim of [balance, perCall, cap > spent ? cap - spent : 0n]) if (lim < amount) amount = lim;
  if (amount < 10n ** 15n) return null; // nothing meaningful to spend
  const args = [amount, BigInt(nowSec + 300)] as const;
  try {
    await c.pub.simulateContract({ ...bb, functionName: "buyback", args, account: c.operator.account });
  } catch (e) {
    // usually the price guard: the pool is above its average price right now. Try again later.
    console.warn(`[buyback] skipped: ${(e as Error).message.split("\n")[0]}`);
    return null;
  }
  const hash = await c.operator.writeContract({ ...bb, functionName: "buyback", args });
  const rc = await c.pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`buyback reverted (${hash})`);
  const burned = await c.pub.readContract({ ...bb, functionName: "totalBurned" });
  return { hypeIn: amount, burned };
}
