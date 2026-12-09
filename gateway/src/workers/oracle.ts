import { parseUnits, type Address, type Hex } from "viem";
import type { Config } from "../config.ts";
import { FEED_HYPE, FEED_TOKEN, oracleAbi, type clients } from "../chain.ts";

/** HYPE/USD mid from Hyperliquid's public info endpoint. */
export async function fetchHypeUsd(fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "allMids" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`hyperliquid ${res.status}`);
  const mids = (await res.json()) as Record<string, string>;
  const v = mids.HYPE;
  if (!v || !/^\d+(\.\d+)?$/.test(v) || !(Number(v) > 0)) throw new Error("no HYPE mid");
  return v;
}

/** Token price in HYPE from the Montra pool (last trade). The USD value is computed by us. */
export async function fetchTokenInHype(token: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn(`https://api.montramarkets.xyz/api/tokens/${token}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`montra ${res.status}`);
  const b = (await res.json()) as { price?: string | number | null; token?: { price?: string | number | null } };
  const p = b.price ?? b.token?.price;
  if (p == null || !(Number(p) > 0)) throw new Error("no token price");
  return plainDecimal(p);
}

/** "7e-7" or 7e-7 (as JSON numbers print for tiny prices) to "0.0000007"; parseUnits needs plain decimals. */
export function plainDecimal(v: string | number): string {
  const s = String(v).trim();
  const m = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m) throw new Error(`bad decimal ${s.slice(0, 40)}`);
  const exp = Number(m[3] ?? 0);
  const digits = m[1]! + (m[2] ?? "");
  const point = m[1]!.length + exp; // position of the decimal point in `digits`
  let out: string;
  if (point <= 0) out = "0." + "0".repeat(-point) + digits;
  else if (point >= digits.length) out = digits + "0".repeat(point - digits.length);
  else out = digits.slice(0, point) + "." + digits.slice(point);
  out = out.replace(/^0+(?=\d)/, "");
  return out.includes(".") ? out.replace(/\.?0+$/, "") || "0" : out;
}

/** Multiply two decimal strings into an 18-decimal integer without floating-point loss. */
export function mul1e18(a: string, b: string): bigint {
  const x = parseUnits(trim(a), 36);
  const y = parseUnits(trim(b), 18);
  return (x * y) / 10n ** 36n;
}
const trim = (s: string) => {
  const [i, f = ""] = s.split(".");
  return f ? `${i}.${f.slice(0, 36)}` : i!;
};

export async function postPrices(cfg: Config, c: ReturnType<typeof clients>, fetchFn: typeof fetch = fetch): Promise<Record<string, string>> {
  if (!c.reporter || !cfg.ORACLE_ADDRESS) return {};
  const hype = await fetchHypeUsd(fetchFn);
  const hype1e18 = parseUnits(trim(hype), 18);
  const ids: Hex[] = [FEED_HYPE];
  const prices: bigint[] = [hype1e18];
  if (cfg.TOKEN_ADDRESS) {
    // A missing token price must not stop the HYPE feed: deposits of HYPE and USDC depend on it.
    try {
      const inHype = await fetchTokenInHype(cfg.TOKEN_ADDRESS, fetchFn);
      ids.push(FEED_TOKEN);
      prices.push(mul1e18(inHype, hype));
    } catch (e) {
      console.error("[oracle] token price skipped:", (e as Error).message);
    }
  }
  const hash = await c.reporter.writeContract({ address: cfg.ORACLE_ADDRESS as Address, abi: oracleAbi, functionName: "postMany", args: [ids, prices] });
  await c.pub.waitForTransactionReceipt({ hash });
  return Object.fromEntries(ids.map((id, i) => [id, prices[i]!.toString()]));
}
