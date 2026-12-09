import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  http,
  keccak256,
  parseAbi,
  parseSignature,
  recoverTypedDataAddress,
  type Address,
  type Chain,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { elysium } from "./chain.ts";
import type { Config } from "./config.ts";
import { createJob, JobError, priceFor, type Ctx, type JobView } from "./jobs.ts";
import { credit, ensureUser } from "./ledger.ts";
import { usableCharacter } from "./characters.ts";
import { modelById, TRAIN_MODEL_ID } from "./models.ts";

/**
 * x402: pay per request in USDC, no account needed. Two rails, both settled by our relayer (it only
 * pays gas; the USDC goes straight from the payer to X402_PAY_TO):
 *
 *  - HyperEVM (eip155:999), scheme "exact": the standard x402 EVM scheme. Circle's USDC there has
 *    EIP-3009, so the payer signs TransferWithAuthorization(from, to = payTo, value, ...) and the
 *    relayer submits transferWithAuthorization in one transaction.
 *  - Elysium (eip155:99901), scheme "permit": Elysium's USDC has no EIP-3009, so the payer signs an
 *    EIP-2612 Permit for the relayer, which then sends permit + transferFrom(payer -> payTo).
 *
 * 1. POST /x402/generate { model, input } without X-PAYMENT -> 402 listing both options in `accepts`.
 * 2. Same request with X-PAYMENT: base64(JSON { x402Version: 1, scheme, network, payload }).
 * 3. The job runs as the paying wallet. A failed job is refunded as credits on that wallet's account.
 */

export const X402_VERSION = 1;
export const HYPEREVM_CHAIN_ID = 999;

const usdcAbi = parseAbi([
  "function nonces(address) view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address,address) view returns (uint256)",
  "function authorizationState(address authorizer, bytes32 nonce) view returns (bool)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function transferFrom(address from, address to, uint256 value) returns (bool)",
  "function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)",
]);
const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;
export const AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export type TxStatus = "success" | "reverted" | "pending" | "rejected";
export type TxState = "success" | "reverted" | "pending" | "unknown";
/** Called with a signed transaction's hash before it is broadcast; broadcast only if it returns true. */
export type OnHash = (hash: Hex) => Promise<boolean>;
export interface Sent {
  status: TxStatus;
  hash: Hex | null;
}
export interface Eip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}
export interface Authorization {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

/** What every rail offers; tests use fakes. */
interface RailBase {
  network: string; // CAIP-2, e.g. eip155:999
  label: string;
  asset: Address;
  domain: Eip712Domain;
  relayer: Address;
  balanceOf(owner: Address): Promise<bigint>;
  relayerGasWei(): Promise<bigint>;
  /** Where a transaction stands now. */
  txState(hash: Hex): Promise<TxState>;
}
export interface PermitRail extends RailBase {
  scheme: "permit";
  nonces(owner: Address): Promise<bigint>;
  allowance(owner: Address): Promise<bigint>;
  /** Sends permit and waits; true if it was mined successfully. */
  permit(owner: Address, value: bigint, deadline: bigint, signature: Hex): Promise<boolean>;
  /**
   * transferFrom(owner -> to). Signed first; `onHash` stores the hash, and only then is it broadcast,
   * so every transaction that can ever land has a stored hash. "rejected": nothing was broadcast.
   * "pending": broadcast, but no receipt yet (the sweep settles it).
   */
  transferFrom(owner: Address, to: Address, value: bigint, onHash: OnHash): Promise<Sent>;
}
export interface ExactRail extends RailBase {
  scheme: "exact";
  authorizationUsed(from: Address, nonce: Hex): Promise<boolean>;
  /** transferWithAuthorization, with the same hash-before-broadcast rule as PermitRail.transferFrom. */
  transferWithAuthorization(a: Authorization, signature: Hex, onHash: OnHash): Promise<Sent>;
}
export type Rail = PermitRail | ExactRail;
/** @deprecated the Elysium rail's old name */
export type X402Chain = PermitRail;

export function x402Enabled(cfg: Config): boolean {
  return Boolean(cfg.X402_RELAYER_KEY && cfg.X402_PAY_TO);
}

export function network(chainId: number) {
  return `eip155:${chainId}`;
}

export function elysiumDomain(cfg: Config): Eip712Domain {
  return { name: cfg.X402_USDC_NAME, version: cfg.X402_USDC_VERSION, chainId: cfg.CHAIN_ID, verifyingContract: cfg.USDC_ADDRESS as Address };
}

export function hyperEvmDomain(cfg: Config): Eip712Domain {
  return { name: cfg.X402_HYPEREVM_USDC_NAME, version: cfg.X402_HYPEREVM_USDC_VERSION, chainId: HYPEREVM_CHAIN_ID, verifyingContract: cfg.X402_HYPEREVM_USDC as Address };
}

/** Relayer transactions on one chain are sent one at a time so their nonces never collide. */
function serial() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = last.then(fn, fn);
    last = run.catch(() => {});
    return run;
  };
}

function viemBase(cfg: Config, chain: Chain, rpc: string, asset: Address) {
  const pub = createPublicClient({ chain, transport: http(rpc, { timeout: 20_000 }) });
  const account = privateKeyToAccount(cfg.X402_RELAYER_KEY as Hex);
  const wallet = createWalletClient({ chain, transport: http(rpc, { timeout: 20_000 }), account });
  const one = serial();

  /** Sign, store the hash through onHash, broadcast, wait up to 60 s. */
  const sendStored = (data: Hex, onHash: OnHash): Promise<Sent> =>
    one(async () => {
      let raw: Hex;
      try {
        const req = await wallet.prepareTransactionRequest({ account, chain, to: asset, data });
        raw = await wallet.signTransaction(req as Parameters<typeof wallet.signTransaction>[0]);
      } catch {
        return { status: "rejected", hash: null }; // e.g. gas estimation saw a revert
      }
      const hash = keccak256(raw);
      if (!(await onHash(hash))) return { status: "rejected", hash: null };
      try {
        await wallet.sendRawTransaction({ serializedTransaction: raw });
      } catch {
        return { status: "pending", hash }; // the node may still have it; the sweep decides
      }
      try {
        const rc = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
        return { status: rc.status === "success" ? "success" : "reverted", hash };
      } catch {
        return { status: "pending", hash };
      }
    });

  const base = {
    asset,
    relayer: account.address,
    balanceOf: (o: Address) => pub.readContract({ address: asset, abi: usdcAbi, functionName: "balanceOf", args: [o] }),
    relayerGasWei: () => pub.getBalance({ address: account.address }),
    txState: async (hash: Hex): Promise<TxState> => {
      const rc = await pub.getTransactionReceipt({ hash }).catch(() => null);
      if (rc) return rc.status === "success" ? "success" : "reverted";
      const tx = await pub.getTransaction({ hash }).catch(() => null);
      return tx ? "pending" : "unknown";
    },
  };
  return { pub, wallet, account, one, sendStored, base };
}

function vrs(signature: Hex) {
  const { v, r, s, yParity } = parseSignature(signature);
  return { v: Number(v ?? BigInt(27 + (yParity ?? 0))), r, s };
}

/** The rails this configuration can run (each needs its USDC address). */
export function viemRails(cfg: Config): Rail[] {
  const rails: Rail[] = [];
  if (cfg.X402_HYPEREVM === "on" && cfg.X402_HYPEREVM_USDC) {
    const chain = defineChain({
      id: HYPEREVM_CHAIN_ID,
      name: "HyperEVM",
      nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
      rpcUrls: { default: { http: [cfg.X402_HYPEREVM_RPC_URL] } },
    });
    const v = viemBase(cfg, chain, cfg.X402_HYPEREVM_RPC_URL, cfg.X402_HYPEREVM_USDC as Address);
    rails.push({
      ...v.base,
      scheme: "exact",
      network: network(HYPEREVM_CHAIN_ID),
      label: "HyperEVM",
      domain: hyperEvmDomain(cfg),
      authorizationUsed: (from, nonce) => v.pub.readContract({ address: v.base.asset, abi: usdcAbi, functionName: "authorizationState", args: [from, nonce] }),
      transferWithAuthorization: (a, signature, onHash) => {
        const { v: vv, r, s } = vrs(signature);
        const data = encodeFunctionData({
          abi: usdcAbi,
          functionName: "transferWithAuthorization",
          args: [a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, vv, r, s],
        });
        return v.sendStored(data, onHash);
      },
    });
  }
  if (cfg.USDC_ADDRESS) {
    const v = viemBase(cfg, elysium(cfg), cfg.RPC_URL, cfg.USDC_ADDRESS as Address);
    const usdc = { address: v.base.asset, abi: usdcAbi } as const;
    rails.push({
      ...v.base,
      scheme: "permit",
      network: network(cfg.CHAIN_ID),
      label: "Elysium",
      domain: elysiumDomain(cfg),
      nonces: (o) => v.pub.readContract({ ...usdc, functionName: "nonces", args: [o] }),
      allowance: (o) => v.pub.readContract({ ...usdc, functionName: "allowance", args: [o, v.account.address] }),
      permit: async (owner, value, deadline, signature) => {
        const { v: vv, r, s } = vrs(signature);
        const res = await v
          .one(async () => {
            const hash = await v.wallet.writeContract({ ...usdc, functionName: "permit", args: [owner, v.account.address, value, deadline, vv, r, s] });
            const rc = await v.pub.waitForTransactionReceipt({ hash, timeout: 60_000 });
            return rc.status === "success";
          })
          .catch(() => false);
        return res;
      },
      transferFrom: (owner, to, value, onHash) => v.sendStored(encodeFunctionData({ abi: usdcAbi, functionName: "transferFrom", args: [owner, to, value] }), onHash),
    });
  }
  return rails;
}

/** Exact price in micro-USD (= USDC units); throws JobError on an unknown model or bad input. */
export function priceOf(modelId: string, input: unknown): bigint {
  const spec = modelById.get(modelId);
  if (!spec) throw new JobError(404, `unknown model ${modelId}`);
  const parsed = spec.input.safeParse(input ?? {});
  if (!parsed.success) throw new JobError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return priceFor(spec, parsed.data);
}

export interface Requirements {
  scheme: string;
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: Record<string, unknown>;
}

export const MAX_TIMEOUT_SECONDS = 300;
/** Payments that failed onchain cost the relayer gas: a payer with this many in an hour waits. */
export const MAX_FAILED_PER_HOUR = 5;

export function requirements(cfg: Config, rail: Rail, model: string, priceMicro: bigint): Requirements {
  return {
    scheme: rail.scheme,
    network: rail.network,
    maxAmountRequired: priceMicro.toString(), // USDC has 6 decimals: 1 unit = 1 micro-USD
    resource: `${cfg.PUBLIC_ORIGIN}/x402/generate`,
    description: `One ${model} output, paid in USDC on ${rail.label}`,
    mimeType: "application/json",
    payTo: cfg.X402_PAY_TO!,
    maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
    asset: rail.asset,
    extra:
      rail.scheme === "exact"
        ? { name: rail.domain.name, version: rail.domain.version } // EIP-712 domain of the USDC (EIP-3009)
        : {
            spender: rail.relayer, // sign the permit for this address; it only pays gas and moves the USDC to payTo
            domain: rail.domain, // EIP-712 domain of the USDC permit
            deadlineMaxSeconds: 3600,
          },
  };
}

interface PaymentHeader {
  x402Version?: number;
  scheme?: string;
  network?: string;
  payload?: {
    // permit
    owner?: string;
    value?: string;
    nonce?: string;
    deadline?: string;
    // exact
    authorization?: { from?: string; to?: string; value?: string; validAfter?: string; validBefore?: string; nonce?: string };
    signature?: string;
  };
}

const isAddr = (s: unknown): s is Address => typeof s === "string" && /^0x[0-9a-fA-F]{40}$/.test(s);
const isUint = (s: unknown): s is string => typeof s === "string" && /^[0-9]{1,78}$/.test(s);
const isB32 = (s: unknown): s is Hex => typeof s === "string" && /^0x[0-9a-fA-F]{64}$/.test(s);
const isSig = (s: unknown): s is Hex => typeof s === "string" && /^0x[0-9a-fA-F]{130}$/.test(s);

export class PaymentError extends Error {
  constructor(
    message: string,
    public status: 400 | 402 | 404 | 409 | 429 | 503 = 402,
  ) {
    super(message);
  }
}

export interface X402Result {
  job: JobView;
  payment: { success: true; transaction: Hex; network: string; payer: string };
}

/** A checked payment, ready to settle. */
interface Verified {
  owner: Address;
  value: bigint;
  nonceKey: string; // decimal; unique per (network, owner)
  /** Cheap onchain checks that the signature can still be used. */
  usable(): Promise<void>;
  settle(onHash: OnHash): Promise<Sent & { why?: string }>;
}

function verifyPermit(cfg: Config, rail: PermitRail, pl: NonNullable<PaymentHeader["payload"]>, price: bigint, nowSec: number): Promise<Verified> {
  if (!isAddr(pl.owner) || !isUint(pl.value) || !isUint(pl.nonce) || !isUint(pl.deadline) || !isSig(pl.signature)) {
    throw new PaymentError("payload needs owner, value, nonce, deadline (decimal strings) and a 65-byte signature", 400);
  }
  const owner = pl.owner.toLowerCase() as Address;
  const value = BigInt(pl.value);
  const nonce = BigInt(pl.nonce);
  const deadline = BigInt(pl.deadline);
  const signature = pl.signature;
  if (value !== price) throw new PaymentError(`value must be exactly ${price} (USDC units) for this request`);
  if (deadline < BigInt(nowSec + 60) || deadline > BigInt(nowSec + 3600)) throw new PaymentError("deadline must be 1 to 60 minutes ahead");
  return recoverTypedDataAddress({
    domain: rail.domain,
    types: PERMIT_TYPES,
    primaryType: "Permit",
    message: { owner, spender: rail.relayer, value, nonce, deadline },
    signature,
  })
    .catch(() => null)
    .then((signer) => {
      if (!signer || signer.toLowerCase() !== owner) throw new PaymentError("signature does not match owner (sign the permit for the spender in the requirements)");
      return {
        owner,
        value,
        nonceKey: nonce.toString(),
        usable: async () => {
          if ((await rail.nonces(owner)) !== nonce) throw new PaymentError("permit nonce is not the owner's current nonce");
        },
        settle: async (onHash) => {
          const permitted = await rail.permit(owner, value, deadline, signature);
          // a permit someone else already sent works too: what matters is the allowance
          if (!permitted && (await rail.allowance(owner).catch(() => 0n)) < value) return { status: "rejected", hash: null, why: "permit was rejected onchain" };
          return rail.transferFrom(owner, cfg.X402_PAY_TO as Address, value, onHash);
        },
      };
    });
}

function verifyExact(cfg: Config, rail: ExactRail, pl: NonNullable<PaymentHeader["payload"]>, price: bigint, nowSec: number): Promise<Verified> {
  const a = pl.authorization;
  if (!a || !isAddr(a.from) || !isAddr(a.to) || !isUint(a.value) || !isUint(a.validAfter) || !isUint(a.validBefore) || !isB32(a.nonce) || !isSig(pl.signature)) {
    throw new PaymentError("payload needs authorization { from, to, value, validAfter, validBefore (decimal strings), nonce (bytes32) } and a 65-byte signature", 400);
  }
  const auth: Authorization = {
    from: a.from.toLowerCase() as Address,
    to: a.to.toLowerCase() as Address,
    value: BigInt(a.value),
    validAfter: BigInt(a.validAfter),
    validBefore: BigInt(a.validBefore),
    nonce: a.nonce.toLowerCase() as Hex,
  };
  const signature = pl.signature;
  if (auth.to !== cfg.X402_PAY_TO!.toLowerCase()) throw new PaymentError("authorization must pay payTo");
  if (auth.value !== price) throw new PaymentError(`value must be exactly ${price} (USDC units) for this request`);
  if (auth.validAfter > BigInt(nowSec)) throw new PaymentError("authorization is not valid yet (validAfter is in the future)");
  if (auth.validBefore < BigInt(nowSec + 20) || auth.validBefore > BigInt(nowSec + 3600)) throw new PaymentError("validBefore must be 20 seconds to 60 minutes ahead");
  return recoverTypedDataAddress({ domain: rail.domain, types: AUTHORIZATION_TYPES, primaryType: "TransferWithAuthorization", message: auth, signature })
    .catch(() => null)
    .then((signer) => {
      if (!signer || signer.toLowerCase() !== auth.from) throw new PaymentError("signature does not match authorization.from (sign TransferWithAuthorization with the USDC domain in the requirements)");
      return {
        owner: auth.from,
        value: auth.value,
        nonceKey: BigInt(auth.nonce).toString(),
        usable: async () => {
          if (await rail.authorizationUsed(auth.from, auth.nonce)) throw new PaymentError("this authorization was already used", 409);
        },
        settle: (onHash) => rail.transferWithAuthorization(auth, signature, onHash),
      };
    });
}

/**
 * Verify a payment for `model`/`input`, settle it onchain and start the job. Throws PaymentError
 * (nothing was charged) or JobError. Settlement happens only after every check that can fail cheaply.
 */
export async function payAndRun(ctx: Ctx, rails: Rail[], header: string, modelId: string, input: unknown, nowSec = Math.floor(Date.now() / 1000)): Promise<X402Result> {
  const { cfg, db } = ctx;
  const price = priceOf(modelId, input);

  let p: PaymentHeader;
  try {
    p = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as PaymentHeader;
  } catch {
    throw new PaymentError("X-PAYMENT is not base64 JSON", 400);
  }
  const rail = p?.x402Version === X402_VERSION ? rails.find((r) => r.network === p.network && r.scheme === p.scheme) : undefined;
  if (!rail) {
    const ok = rails.map((r) => `scheme "${r.scheme}" on "${r.network}"`).join(" or ");
    throw new PaymentError(`unsupported payment: use x402Version ${X402_VERSION} with ${ok}`);
  }
  const pl = p.payload ?? {};
  const v = rail.scheme === "permit" ? await verifyPermit(cfg, rail, pl, price, nowSec) : await verifyExact(cfg, rail, pl, price, nowSec);
  const owner = v.owner;

  // Cheap checks before any transaction: the job must be able to start for this wallet.
  const failed = await db.query(`SELECT COUNT(*) AS n FROM x402_payments WHERE owner = $1 AND status = 'failed' AND created_at > now() - interval '1 hour'`, [owner]);
  if (Number(failed.rows[0]?.n ?? 0) >= MAX_FAILED_PER_HOUR) throw new PaymentError("too many failed payments from this wallet in the last hour; try again later", 429);
  // No account is created before the payment settles: a valid signature alone must not add users.
  const t = await ctx.tierOf(owner);
  const open = await db.query(
    `SELECT COUNT(*) AS n FROM jobs j JOIN users u ON u.id = j.user_id WHERE u.wallet = $1 AND j.status IN ('queued','running') AND j.model <> $2`,
    [owner, TRAIN_MODEL_ID],
  );
  if (Number(open.rows[0]?.n ?? 0) >= t.perks.concurrentJobs) throw new PaymentError(`this wallet already runs ${t.perks.concurrentJobs} job(s); wait for it to finish`, 409);
  if (ctx.provider.supports && !ctx.provider.supports(modelId)) throw new PaymentError("this model is not available yet", 503);
  // A character must be the payer's own and trained, checked before any money moves.
  const character = (input as { character?: unknown } | null)?.character;
  if (character != null) {
    const u = await db.query(`SELECT id FROM users WHERE wallet = $1`, [owner]);
    if (!u.rows[0]) throw new PaymentError("character not found", 404);
    await usableCharacter(ctx, Number(u.rows[0].id), String(character)).catch((e) => {
      throw e instanceof JobError ? new PaymentError(e.message, e.status === 404 ? 404 : 409) : e;
    });
  }
  await v.usable();
  if ((await rail.balanceOf(owner)) < v.value) throw new PaymentError(`the payer's USDC balance on ${rail.label} is too low`);
  if ((await rail.relayerGasWei()) < BigInt(Math.round(cfg.X402_MIN_RELAYER_HYPE * 1e18))) {
    console.error(`[x402] relayer gas on ${rail.label} is below X402_MIN_RELAYER_HYPE: top it up`);
    throw new PaymentError("payments are paused for a moment; try again later", 503);
  }

  // One settlement per (network, owner, nonce), even for parallel requests carrying the same signature.
  const claim = await db.query(
    `INSERT INTO x402_payments (network, owner, nonce, value_units, model, status) VALUES ($1,$2,$3,$4,$5,'settling')
     ON CONFLICT (network, owner, nonce) DO NOTHING RETURNING id`,
    [rail.network, owner, v.nonceKey, v.value.toString(), modelId],
  );
  if (!claim.rows.length) throw new PaymentError("this payment signature was already used", 409);
  const payId = Number(claim.rows[0]!.id);
  const fail = async (why: string) => {
    await db.query(`UPDATE x402_payments SET status = 'failed', error = $2 WHERE id = $1`, [payId, why]);
    throw new PaymentError(why);
  };

  const tx = await v
    .settle(async (hash) => {
      const r = await db.query(`UPDATE x402_payments SET tx_hash = $2 WHERE id = $1 AND status = 'settling' RETURNING id`, [payId, hash]);
      return r.rows.length > 0;
    })
    .catch((): Sent & { why?: string } => ({ status: "rejected", hash: null }));
  if (tx.status === "pending") {
    throw new PaymentError(
      `the USDC transfer ${tx.hash} is still confirming. Do not pay again: once it confirms, the amount is credited to ${owner}'s account (sign in with that wallet to use it).`,
      409,
    );
  }
  if (tx.status !== "success" || !tx.hash) return fail(tx.why ?? "USDC transfer failed onchain");

  // Paid. Book it as credits on the payer's account, then run the job from those credits.
  const user = await ensureUser(db, owner);
  const who = { user, apiKeyId: null, dailyCapMicro: null };
  await bookPaid(db, payId, user.id, tx.hash, v.value, owner, v.nonceKey);
  let job: JobView;
  try {
    job = await createJob(ctx, who, modelId, input, false);
  } catch (e) {
    const msg = e instanceof JobError ? e.message : "could not start the job";
    await db.query(`UPDATE x402_payments SET error = $2 WHERE id = $1`, [payId, msg]);
    throw new JobError(409, `${msg}. The payment (${tx.hash}) is kept as credits on ${owner}; sign in with that wallet to use them.`);
  }
  await db.query(`UPDATE x402_payments SET job_id = $2 WHERE id = $1`, [payId, job.id]);
  return { job, payment: { success: true, transaction: tx.hash, network: rail.network, payer: owner } };
}

/** Credit a confirmed payment to the payer (idempotent: the ledger ref is the transaction hash). */
async function bookPaid(db: Ctx["db"], payId: number, userId: number, hash: Hex, value: bigint, owner: string, nonce: string, note?: string) {
  await credit(db, userId, "deposit", `x402:${hash}`, value, 0n, { via: "x402", owner, nonce });
  await db.query(`UPDATE x402_payments SET status = 'paid', tx_hash = $2, error = COALESCE($3, error) WHERE id = $1`, [payId, hash, note ?? null]);
}

/**
 * Settle payments a request left in 'settling' (a gateway restart, or a transfer that confirmed late).
 * A confirmed transfer becomes credits on the payer's account; one that reverted, or that the chain
 * never saw, is marked failed. Rows younger than `minAgeSec` may still have a live request.
 */
export async function sweepX402(db: Ctx["db"], rails: Rail | Rail[], minAgeSec = 600, dropAfterSec = 1800): Promise<number> {
  const byNet = new Map((Array.isArray(rails) ? rails : [rails]).map((r) => [r.network, r]));
  const { rows } = await db.query(
    `SELECT id, network, owner, nonce, value_units, tx_hash, EXTRACT(EPOCH FROM now() - created_at) AS age
       FROM x402_payments WHERE status = 'settling' AND created_at <= now() - make_interval(secs => $1) ORDER BY id LIMIT 50`,
    [minAgeSec],
  );
  let done = 0;
  for (const r of rows) {
    const id = Number(r.id);
    if (!r.tx_hash) {
      // The hash is stored before broadcast, so no transfer can exist. This also stops a late request
      // from broadcasting (it records its hash only while the row is still 'settling').
      await db.query(`UPDATE x402_payments SET status = 'failed', error = 'not settled' WHERE id = $1 AND status = 'settling' AND tx_hash IS NULL`, [id]);
      done++;
      continue;
    }
    const rail = byNet.get(String(r.network));
    if (!rail) continue; // that rail is off right now; keep the row for when it is back
    const state = await rail.txState(r.tx_hash as Hex).catch(() => null);
    if (state === "success") {
      const user = await ensureUser(db, String(r.owner));
      await bookPaid(db, id, user.id, r.tx_hash as Hex, BigInt(String(r.value_units)), String(r.owner), String(r.nonce), "confirmed late: kept as credits");
      done++;
    } else if (state === "reverted" || (state === "unknown" && Number(r.age) > dropAfterSec)) {
      await db.query(`UPDATE x402_payments SET status = 'failed', error = $2 WHERE id = $1 AND status = 'settling'`, [id, state === "reverted" ? "USDC transfer reverted" : "transfer was never mined"]);
      done++;
    }
  }
  return done;
}

/** A job started through x402: readable by its id alone (the id is 256 random bits). */
export async function isX402Job(ctx: Ctx, jobId: string): Promise<boolean> {
  const { rows } = await ctx.db.query(`SELECT 1 FROM x402_payments WHERE job_id = $1`, [jobId]);
  return rows.length > 0;
}
