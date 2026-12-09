import { BaseError, createPublicClient, http, parseAbi, type Abi, type Address, type Hex } from "viem";
import { useAccount, useSwitchChain } from "wagmi";
import { getWalletClient } from "wagmi/actions";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { ELYSIUM } from "./config";
import { elysium, wagmiConfig } from "./wallet";

/** Reads go straight to the official Elysium RPC, never through the wallet's own RPC. */
export const chainClient = createPublicClient({ chain: elysium, transport: http(ELYSIUM.rpc) });

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
export const creditsAbi = parseAbi([
  "function depositNative(bytes32 account) payable",
  "function depositToken(address asset, uint256 amount, bytes32 account)",
]);
export const stakingAbi = parseAbi([
  "function stake(uint256 amount)",
  "function requestUnstake(uint256 amount)",
  "function restake()",
  "function withdraw(address to)",
  "function claimRewards(address to) returns (uint256)",
  "function staked(address) view returns (uint256)",
  "function unbonding(address) view returns (uint128 amount, uint64 readyAt)",
  "function pendingRewards(address) view returns (uint256)",
]);
export const earnAbi = parseAbi(["function claim(address account, uint256 cumulative, bytes32[] proof)"]);

/** The error's first line plus the revert reason, which viem puts further down. */
export function txError(e: unknown): string {
  const head = ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? String(e)).split("\n")[0]!;
  const hit = e instanceof BaseError ? (e.walk((x) => typeof (x as { reason?: unknown }).reason === "string") as { reason?: string } | null) : null;
  const reason = hit?.reason ?? (e instanceof BaseError ? (e.walk((x) => typeof (x as { errorName?: unknown }).errorName === "string") as { errorName?: string } | null)?.errorName : undefined);
  const text = reason && !head.includes(reason) ? `${head} ${reason}` : head;
  // Some wallets ship an Elysium RPC that only relays certain apps' transactions.
  if (/only carries|eth_sendRawTransaction/i.test(text)) {
    return `Your wallet's Elysium RPC refused this transaction. In the wallet's network settings, set Elysium's RPC to ${ELYSIUM.rpc} and try again.`;
  }
  return text;
}

export interface Call {
  address: Address;
  abi: Abi;
  functionName: string;
  args?: readonly unknown[];
  value?: bigint;
}

/**
 * Connect, switch to Elysium and send one contract call. The call is simulated and its gas
 * estimated on the official RPC first, so a wallet pointed at another chain or a filtered RPC
 * cannot get the estimate wrong. Resolves once the transaction is mined.
 */
export function useElysiumTx() {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { openConnectModal } = useConnectModal();
  const send = async (call: Call): Promise<Hex> => {
    if (!address) {
      openConnectModal?.();
      throw new Error("connect a wallet first");
    }
    if (chainId !== ELYSIUM.id) await switchChainAsync({ chainId: ELYSIUM.id });
    const wallet = await getWalletClient(wagmiConfig, { chainId: ELYSIUM.id, account: address });
    if ((await wallet.getChainId()) !== ELYSIUM.id) throw new Error(`switch your wallet to Elysium (chain ${ELYSIUM.id}) and try again`);
    const c = { ...call, account: address } as Parameters<typeof chainClient.simulateContract>[0];
    await chainClient.simulateContract(c);
    const gas = ((await chainClient.estimateContractGas(c as Parameters<typeof chainClient.estimateContractGas>[0])) * 13n) / 10n;
    const hash = await wallet.writeContract({ ...(c as Parameters<typeof wallet.writeContract>[0]), chain: elysium, gas });
    const rc = await chainClient.waitForTransactionReceipt({ hash });
    if (rc.status !== "success") throw new Error(`transaction reverted (${hash})`);
    return hash;
  };
  return { address, send };
}

/** Approve `spender` for `amount` of `token` if the current allowance is short. */
export async function ensureAllowance(send: (c: Call) => Promise<Hex>, owner: Address, token: Address, spender: Address, amount: bigint) {
  const have = await chainClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] });
  if (have >= amount) return;
  await send({ address: token, abi: erc20Abi, functionName: "approve", args: [spender, amount] });
}
