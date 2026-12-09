import { createPublicClient, createWalletClient, defineChain, http, keccak256, parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Config } from "./config.ts";

export const creditsAbi = parseAbi([
  "event Deposited(address indexed payer, address indexed asset, uint256 amount, bytes32 indexed account)",
  "function burnUsed(uint256 amount, bytes32 batchId)",
  "function tokenHeldForCredits() view returns (uint256)",
  "function burnRoomToday() view returns (uint256)",
]);
export const receiptsAbi = parseAbi(["function seal(uint256 hour, bytes32 root, uint32 count)", "function seals(uint256) view returns (bytes32 root, uint32 count, uint64 sealedAt)"]);
export const oracleAbi = parseAbi([
  "function postMany(bytes32[] ids, uint256[] prices)",
  "function conservative(bytes32 id, uint32 windowSec) view returns (uint256)",
]);
export const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)", "function decimals() view returns (uint8)"]);

/** Feed ids are keccak256 of a plain label so anyone can recompute them. */
export const feedId = (label: string): Hex => keccak256(toHex(label));
export const FEED_HYPE = feedId("HYPE/USD");
export const FEED_TOKEN = feedId("TOKEN/USD");

export function elysium(cfg: Config) {
  return defineChain({
    id: cfg.CHAIN_ID,
    name: "Elysium",
    nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
    rpcUrls: { default: { http: [cfg.RPC_URL] } },
  });
}

export function clients(cfg: Config) {
  const chain = elysium(cfg);
  const pub = createPublicClient({ chain, transport: http(cfg.RPC_URL) });
  const wallet = (key?: string) =>
    key ? createWalletClient({ chain, transport: http(cfg.RPC_URL), account: privateKeyToAccount(key as Hex) }) : null;
  return { pub, operator: wallet(cfg.OPERATOR_KEY), reporter: wallet(cfg.REPORTER_KEY) };
}

export type Pub = ReturnType<typeof clients>["pub"];

export const asAddress = (s: string | undefined) => (s ? (s.toLowerCase() as Address) : undefined);
