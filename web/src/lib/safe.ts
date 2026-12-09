/**
 * A small Safe client for Elysium, where the Safe web app does not run. The Safe contracts
 * themselves (v1.3.0 to v1.5.0) are deployed on Elysium at their usual addresses, so this only
 * builds transactions, collects owner signatures (EIP-712, passed around in a link) and executes.
 * Nothing is stored on a server: the link carries the proposal and the signatures.
 */
import {
  concat,
  createPublicClient,
  decodeFunctionData,
  encodeFunctionData,
  encodePacked,
  getAddress,
  http,
  isAddress,
  isHex,
  parseAbi,
  parseAbiItem,
  parseEther,
  recoverTypedDataAddress,
  size,
  zeroAddress,
  type AbiFunction,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { ELYSIUM, HYPEREVM } from "./config";

/** Official Safe proxy factories (v1.5.0, v1.4.1, v1.3.0, v1.3.0 eip155). All exist on Elysium. */
export const SAFE_FACTORIES = [
  "0x14F2982D601c9458F93bd70B218933A6f8165e7b",
  "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
  "0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2",
  "0xC22834581EbC8527d974F8a1c97E1bEA4EF910BC",
] as const satisfies readonly Address[];
/** v1.4.1 defaults for a new Safe: the L2 singleton (emits events) and its fallback handler. */
export const SAFE_L2_141: Address = "0x29fcB43b46531BcA003ddC8FCB67FFE91900C762";
export const FALLBACK_141: Address = "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99";
/** Batches run through MultiSendCallOnly: it refuses delegatecalls inside the batch. */
export const MULTISEND_CALL_ONLY: Address = "0x9641d764fc13c8B624c04430C7356C1C7C8102e2";

export const factoryAbi = parseAbi([
  "function createProxyWithNonce(address _singleton, bytes initializer, uint256 saltNonce) returns (address proxy)",
]);
export const safeAbi = parseAbi([
  "function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function nonce() view returns (uint256)",
  "function VERSION() view returns (string)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
]);
const multiSendAbi = parseAbi(["function multiSend(bytes transactions) payable"]);

export const elysiumClient = createPublicClient({ transport: http(ELYSIUM.rpc) }) as PublicClient;
export const hyperClient = createPublicClient({ transport: http(HYPEREVM.rpc) }) as PublicClient;

// ------------------------------------------------------------------ reading a Safe

export interface SafeInfo {
  address: Address;
  deployed: boolean;
  owners: Address[];
  threshold: number;
  nonce: bigint;
  version: string;
  balance: bigint;
}

export async function readSafe(client: PublicClient, address: Address): Promise<SafeInfo> {
  const code = await client.getCode({ address });
  if (!code || code === "0x") return { address, deployed: false, owners: [], threshold: 0, nonce: 0n, version: "", balance: 0n };
  const [owners, threshold, nonce, version, balance] = await Promise.all([
    client.readContract({ address, abi: safeAbi, functionName: "getOwners" }),
    client.readContract({ address, abi: safeAbi, functionName: "getThreshold" }),
    client.readContract({ address, abi: safeAbi, functionName: "nonce" }),
    client.readContract({ address, abi: safeAbi, functionName: "VERSION" }).catch(() => "?"),
    client.getBalance({ address }),
  ]);
  return { address, deployed: true, owners: [...owners], threshold: Number(threshold), nonce, version, balance };
}

// ------------------------------------------------------------------ deploying on Elysium

export interface Deployment {
  factory: Address;
  singleton: Address;
  initializer: Hex;
  saltNonce: bigint;
  owners: Address[];
  threshold: number;
  /** Contracts the setup call relies on; each must have code on Elysium. */
  needs: Address[];
}

function readSetup(initializer: Hex) {
  const { functionName, args } = decodeFunctionData({ abi: safeAbi, data: initializer });
  if (functionName !== "setup") throw new Error("the initializer is not a Safe setup call");
  const [owners, threshold, to, , fallbackHandler] = args;
  return { owners: [...owners], threshold: Number(threshold), needs: [to, fallbackHandler].filter((a) => a !== zeroAddress) };
}

/**
 * Read how a Safe was created on HyperEVM, so the same call on Elysium gives the same address.
 * Works when the creation transaction called a Safe factory directly (the Safe app's "pay now").
 */
export async function deploymentFromHyperEvm(txHash: Hex): Promise<Deployment> {
  const tx = await hyperClient.getTransaction({ hash: txHash });
  const to = tx.to ? getAddress(tx.to) : null;
  const factory = SAFE_FACTORIES.find((f) => f === to);
  if (!factory) {
    throw new Error(
      "this transaction did not call a Safe factory directly (it may have been relayed or batched). Use “New Safe” below with the same owners and threshold instead.",
    );
  }
  const { functionName, args } = decodeFunctionData({ abi: factoryAbi, data: tx.input });
  if (functionName !== "createProxyWithNonce") throw new Error("unsupported factory call");
  const [singleton, initializer, saltNonce] = args;
  return { factory, singleton, initializer, saltNonce, ...readSetup(initializer) };
}

/** A fresh v1.4.1 Safe, set up the way the Safe app sets one up. */
export function newDeployment(owners: Address[], threshold: number, saltNonce: bigint): Deployment {
  const initializer = encodeFunctionData({
    abi: safeAbi,
    functionName: "setup",
    args: [owners, BigInt(threshold), zeroAddress, "0x", FALLBACK_141, zeroAddress, 0n, zeroAddress],
  });
  return { factory: "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67", singleton: SAFE_L2_141, initializer, saltNonce, owners, threshold, needs: [FALLBACK_141] };
}

/** The address the factory would create on Elysium, from a dry run. Also checks every contract it needs exists there. */
export async function predictOnElysium(d: Deployment): Promise<Address> {
  for (const a of [d.factory, d.singleton, ...d.needs]) {
    const code = await elysiumClient.getCode({ address: a });
    if (!code || code === "0x") throw new Error(`contract ${a} is not deployed on Elysium, so this Safe cannot be copied there`);
  }
  const { result } = await elysiumClient.simulateContract({
    address: d.factory,
    abi: factoryAbi,
    functionName: "createProxyWithNonce",
    args: [d.singleton, d.initializer, d.saltNonce],
  });
  return result;
}

// ------------------------------------------------------------------ transactions

export interface Call {
  to: Address;
  /** wei, as a decimal string */
  value: string;
  data: Hex;
  /** When the data was built from a function, its signature and arguments, re-checked on display. */
  fn?: string;
  args?: string[];
}

export interface Proposal {
  v: 1;
  chainId: number;
  safe: Address;
  nonce: string;
  calls: Call[];
  /** owner (checksummed) => 65-byte EIP-712 signature */
  sigs: Record<string, Hex>;
}

export interface SafeTx {
  to: Address;
  value: bigint;
  data: Hex;
  operation: 0 | 1;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: Address;
  refundReceiver: Address;
  nonce: bigint;
}

const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

/** One call goes out directly; several go through MultiSendCallOnly as one delegatecall. */
export function toSafeTx(p: Proposal): SafeTx {
  if (p.calls.length === 0) throw new Error("no calls");
  const base = { safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: zeroAddress, refundReceiver: zeroAddress, nonce: BigInt(p.nonce) };
  if (p.calls.length === 1) {
    const c = p.calls[0]!;
    return { ...base, to: c.to, value: BigInt(c.value), data: c.data, operation: 0 };
  }
  const packed = concat(
    p.calls.map((c) => encodePacked(["uint8", "address", "uint256", "uint256", "bytes"], [0, c.to, BigInt(c.value), BigInt(size(c.data)), c.data])),
  );
  return { ...base, to: MULTISEND_CALL_ONLY, value: 0n, data: encodeFunctionData({ abi: multiSendAbi, functionName: "multiSend", args: [packed] }), operation: 1 };
}

export function typedData(p: Proposal) {
  return {
    domain: { chainId: p.chainId, verifyingContract: p.safe },
    types: SAFE_TX_TYPES,
    primaryType: "SafeTx" as const,
    message: toSafeTx(p),
  };
}

/** Who signed, for each signature that recovers to one of the owners. Others are dropped. */
export async function validSigners(p: Proposal, owners: Address[]): Promise<Map<Address, Hex>> {
  const out = new Map<Address, Hex>();
  const ownerSet = new Set(owners.map((o) => getAddress(o)));
  for (const [claimed, sig] of Object.entries(p.sigs)) {
    if (!isHex(sig) || size(sig) !== 65) continue;
    const who = await recoverTypedDataAddress({ ...typedData(p), signature: sig }).catch(() => null);
    if (who && who === getAddress(claimed) && ownerSet.has(who)) out.set(who, sig);
  }
  return out;
}

/** Signatures sorted by owner address, as the Safe requires. */
export function packSignatures(sigs: Map<Address, Hex>, threshold: number): Hex {
  const sorted = [...sigs.entries()].sort(([a], [b]) => (BigInt(a) < BigInt(b) ? -1 : 1)).slice(0, threshold);
  return concat(sorted.map(([, s]) => s));
}

// ------------------------------------------------------------------ building calls

/** Arguments typed for viem from plain strings: numbers become bigint, "true"/"false" become bool. */
function coerce(type: string, raw: string): unknown {
  const v = raw.trim();
  if (/^u?int\d*$/.test(type)) return BigInt(v);
  if (type === "bool") {
    if (v !== "true" && v !== "false") throw new Error(`expected true or false, got ${v}`);
    return v === "true";
  }
  if (type === "address") {
    if (!isAddress(v)) throw new Error(`not an address: ${v}`);
    return getAddress(v);
  }
  if (type.endsWith("]") || type === "tuple") throw new Error("arrays and tuples are not supported here: paste raw calldata instead");
  return v;
}

export function parseFunction(signature: string): AbiFunction {
  const item = parseAbiItem(`function ${signature.trim().replace(/^function\s+/, "")}`);
  if (item.type !== "function") throw new Error("not a function signature");
  return item;
}

export function encodeCall(signature: string, args: string[]): Hex {
  const fn = parseFunction(signature);
  if (fn.inputs.length !== args.length) throw new Error(`${fn.name} takes ${fn.inputs.length} argument(s), got ${args.length}`);
  return encodeFunctionData({ abi: [fn], functionName: fn.name, args: fn.inputs.map((i, k) => coerce(i.type, args[k]!)) });
}

/** For display: does the stored data match the function and arguments it claims to be? */
export function callMatches(c: Call): boolean | null {
  if (!c.fn) return null;
  try {
    return encodeCall(c.fn, c.args ?? []) === c.data;
  } catch {
    return false;
  }
}

export function makeCall(to: string, valueHype: string, data: { fn: string; args: string[] } | { raw: string }): Call {
  if (!isAddress(to.trim())) throw new Error(`not an address: ${to}`);
  const value = parseEther(valueHype.trim() || "0").toString();
  if ("raw" in data) {
    const raw = (data.raw.trim() || "0x") as Hex;
    if (!isHex(raw) || raw.length % 2 !== 0) throw new Error("calldata must be 0x-prefixed hex");
    return { to: getAddress(to.trim()), value, data: raw };
  }
  return { to: getAddress(to.trim()), value, data: encodeCall(data.fn, data.args), fn: data.fn.trim(), args: data.args.map((a) => a.trim()) };
}

// ------------------------------------------------------------------ sharing

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

/** The proposal travels in the URL fragment, which browsers never send to a server. */
export function proposalLink(p: Proposal): string {
  return `${window.location.origin}/app/safe#p=${b64(JSON.stringify(p))}`;
}

/** Parse and validate a shared proposal; anything malformed is rejected, not trusted. */
export function readProposal(hash: string): Proposal | null {
  const m = /^#p=([A-Za-z0-9_-]+)$/.exec(hash);
  if (!m) return null;
  try {
    const p = JSON.parse(unb64(m[1]!)) as Proposal;
    if (p.v !== 1 || p.chainId !== ELYSIUM.id || !isAddress(p.safe) || !/^\d+$/.test(p.nonce)) return null;
    if (!Array.isArray(p.calls) || p.calls.length === 0 || p.calls.length > 50) return null;
    for (const c of p.calls) if (!isAddress(c.to) || !/^\d+$/.test(c.value) || !isHex(c.data)) return null;
    if (typeof p.sigs !== "object" || p.sigs === null) return null;
    return { ...p, safe: getAddress(p.safe), calls: p.calls.map((c) => ({ ...c, to: getAddress(c.to) })) };
  } catch {
    return null;
  }
}
