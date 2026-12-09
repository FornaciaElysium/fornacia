import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import type { Ctx } from "../src/jobs.ts";
import { ensureUser, getBalance } from "../src/ledger.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { tierOf } from "../src/tiers.ts";
import { AUTHORIZATION_TYPES, elysiumDomain, hyperEvmDomain, sweepX402, type ExactRail, type PermitRail, type Sent } from "../src/x402.ts";

const USDC = "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65";
const HUSDC = "0xb88339CB7199b77E23DB6E890353E22632Ba630f";
const TREASURY = "0x00000000000000000000000000000000000071ea";
const relayer = privateKeyToAccount(generatePrivateKey());

function fakeChain() {
  const nonces = new Map<string, bigint>();
  const balances = new Map<string, bigint>();
  const allowance = new Map<string, bigint>();
  const transfers: { from: string; to: string; value: bigint }[] = [];
  let gas = 10n ** 18n;
  let failTransfer = false;
  let confirmLate = false; // broadcast, but no receipt within the request
  const states = new Map<string, "success" | "reverted" | "pending" | "unknown">();
  const recorded: string[] = [];
  const x: PermitRail = {
    scheme: "permit",
    network: "eip155:99901",
    label: "Elysium",
    asset: USDC,
    domain: { name: "USDC", version: "1", chainId: 99901, verifyingContract: USDC },
    relayer: relayer.address,
    nonces: async (o) => nonces.get(o.toLowerCase()) ?? 0n,
    balanceOf: async (o) => balances.get(o.toLowerCase()) ?? 0n,
    allowance: async (o) => allowance.get(o.toLowerCase()) ?? 0n,
    relayerGasWei: async () => gas,
    permit: async (o, value) => {
      const k = o.toLowerCase();
      nonces.set(k, (nonces.get(k) ?? 0n) + 1n);
      allowance.set(k, value);
      return true;
    },
    transferFrom: async (o, to, value, onHash) => {
      const k = o.toLowerCase();
      if (failTransfer || (allowance.get(k) ?? 0n) < value || (balances.get(k) ?? 0n) < value) return { status: "rejected", hash: null } as Sent;
      const hash = `0x${String(recorded.length + 1).padStart(64, "0")}` as Hex;
      if (!(await onHash(hash))) return { status: "rejected", hash: null } as Sent;
      recorded.push(hash);
      allowance.set(k, (allowance.get(k) ?? 0n) - value);
      balances.set(k, (balances.get(k) ?? 0n) - value);
      transfers.push({ from: k, to, value });
      if (confirmLate) {
        states.set(hash, "pending");
        return { status: "pending", hash } as Sent;
      }
      states.set(hash, "success");
      return { status: "success", hash } as Sent;
    },
    txState: async (h) => states.get(h) ?? "unknown",
  };
  return { x, balances, transfers, states, setGas: (v: bigint) => (gas = v), setFailTransfer: (v: boolean) => (failTransfer = v), setConfirmLate: (v: boolean) => (confirmLate = v) };
}

/** HyperEVM: EIP-3009, like Circle's USDC (an authorization nonce is used once, by whoever submits it). */
function fakeHyper() {
  const balances = new Map<string, bigint>();
  const used = new Set<string>();
  const transfers: { from: string; to: string; value: bigint }[] = [];
  let n = 0;
  const x: ExactRail = {
    scheme: "exact",
    network: "eip155:999",
    label: "HyperEVM",
    asset: HUSDC,
    domain: { name: "USDC", version: "2", chainId: 999, verifyingContract: HUSDC },
    relayer: relayer.address,
    balanceOf: async (o) => balances.get(o.toLowerCase()) ?? 0n,
    relayerGasWei: async () => 10n ** 18n,
    txState: async () => "success",
    authorizationUsed: async (from, nonce) => used.has(`${from.toLowerCase()}:${nonce.toLowerCase()}`),
    transferWithAuthorization: async (a, _sig, onHash) => {
      const key = `${a.from.toLowerCase()}:${a.nonce.toLowerCase()}`;
      if (used.has(key) || (balances.get(a.from.toLowerCase()) ?? 0n) < a.value) return { status: "rejected", hash: null };
      const hash = `0x${"e".repeat(48)}${String(++n).padStart(16, "0")}` as Hex;
      if (!(await onHash(hash))) return { status: "rejected", hash: null };
      used.add(key);
      balances.set(a.from.toLowerCase(), (balances.get(a.from.toLowerCase()) ?? 0n) - a.value);
      transfers.push({ from: a.from.toLowerCase(), to: a.to, value: a.value });
      return { status: "success", hash };
    },
  };
  return { x, balances, transfers };
}

async function setup() {
  const cfg = {
    ...loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" }),
    FILES_DIR: await mkdtemp(join(tmpdir(), "gw-x-")),
    PUBLIC_ORIGIN: "https://gw.test",
    USDC_ADDRESS: USDC,
    X402_PAY_TO: TREASURY,
    X402_RELAYER_KEY: "0x01",
  };
  const db = await openDb("memory://");
  const provider = new MockProvider();
  const ctx: Ctx = { db, cfg, provider, tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => true };
  const chain = fakeChain();
  const hyper = fakeHyper();
  const app = buildApp(ctx, async () => true, { x402: [hyper.x, chain.x] });
  const payer = privateKeyToAccount(generatePrivateKey());
  chain.balances.set(payer.address.toLowerCase(), 1_000_000n); // 1 USDC
  hyper.balances.set(payer.address.toLowerCase(), 1_000_000n);

  const sign = async (o: { value: bigint; nonce?: bigint; deadline?: bigint; spender?: Address; signer?: typeof payer }) => {
    const deadline = o.deadline ?? BigInt(Math.floor(Date.now() / 1000) + 600);
    const nonce = o.nonce ?? 0n;
    const signature = await (o.signer ?? payer).signTypedData({
      domain: elysiumDomain(cfg),
      types: { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
      primaryType: "Permit",
      message: { owner: payer.address, spender: o.spender ?? relayer.address, value: o.value, nonce, deadline },
    });
    const h = { x402Version: 1, scheme: "permit", network: "eip155:99901", payload: { owner: payer.address, value: o.value.toString(), nonce: nonce.toString(), deadline: deadline.toString(), signature } };
    return Buffer.from(JSON.stringify(h)).toString("base64");
  };
  const gen = async (payment?: string, body: unknown = { model: "z-image-turbo", input: { prompt: "x" } }) => {
    const res = await app.request("/x402/generate", {
      method: "POST",
      headers: { "content-type": "application/json", ...(payment ? { "x-payment": payment } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any>, header: res.headers.get("x-payment-response") };
  };
  /** x402 "exact" on HyperEVM: sign TransferWithAuthorization. */
  const signExact = async (o: { value: bigint; to?: Address; nonce?: Hex; validAfter?: bigint; validBefore?: bigint; chainId?: number; signer?: typeof payer }) => {
    const now = Math.floor(Date.now() / 1000);
    const auth = {
      from: payer.address,
      to: o.to ?? TREASURY,
      value: o.value,
      validAfter: o.validAfter ?? BigInt(now - 600),
      validBefore: o.validBefore ?? BigInt(now + 300),
      nonce: o.nonce ?? (`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")}` as Hex),
    };
    const signature = await (o.signer ?? payer).signTypedData({
      domain: { ...hyperEvmDomain(cfg), chainId: o.chainId ?? 999 },
      types: AUTHORIZATION_TYPES,
      primaryType: "TransferWithAuthorization",
      message: auth,
    });
    const h = {
      x402Version: 1,
      scheme: "exact",
      network: "eip155:999",
      payload: { signature, authorization: { ...auth, value: String(auth.value), validAfter: String(auth.validAfter), validBefore: String(auth.validBefore) } },
    };
    return Buffer.from(JSON.stringify(h)).toString("base64");
  };
  return { cfg, db, ctx, provider, chain, hyper, app, payer, sign, signExact, gen };
}

describe("x402 (USDC permit on Elysium)", () => {
  it("asks for payment, then settles the permit to the treasury and runs the job", async () => {
    const e = await setup();
    const ask = await e.gen();
    expect(ask.status).toBe(402);
    expect(ask.body.accepts[1]).toMatchObject({ scheme: "permit", network: "eip155:99901", maxAmountRequired: "10000", payTo: TREASURY, asset: USDC });
    expect(ask.body.accepts[1].extra.spender).toBe(relayer.address);
    expect(ask.body.accepts[0]).toMatchObject({ scheme: "exact", network: "eip155:999", maxAmountRequired: "10000", payTo: TREASURY, asset: HUSDC, extra: { name: "USDC", version: "2" } });

    const r = await e.gen(await e.sign({ value: 10_000n }));
    expect(r.status).toBe(202);
    expect(r.body.status).toBe("done");
    expect(JSON.parse(Buffer.from(r.header!, "base64").toString())).toMatchObject({ success: true, network: "eip155:99901", payer: e.payer.address.toLowerCase() });
    expect(e.chain.transfers).toEqual([{ from: e.payer.address.toLowerCase(), to: TREASURY, value: 10_000n }]);
    // the payment was booked and spent on the job: nothing left over
    const u = await ensureUser(e.db, e.payer.address);
    expect((await getBalance(e.db, u.id)).totalMicro).toBe(0n);
    const poll = await e.app.request(`/x402/jobs/${r.body.id}`);
    expect(((await poll.json()) as { status: string }).status).toBe("done");
  });

  it("refuses wrong amounts, foreign signatures, bad deadlines and reused permits without moving funds", async () => {
    const e = await setup();
    const other = privateKeyToAccount(generatePrivateKey());
    const now = Math.floor(Date.now() / 1000);
    expect((await e.gen(await e.sign({ value: 9_999n }))).status).toBe(402);
    expect((await e.gen(await e.sign({ value: 10_000n, signer: other }))).body.error).toMatch(/signature/);
    expect((await e.gen(await e.sign({ value: 10_000n, spender: other.address }))).body.error).toMatch(/signature/);
    expect((await e.gen(await e.sign({ value: 10_000n, deadline: BigInt(now + 10) }))).body.error).toMatch(/deadline/);
    expect((await e.gen(await e.sign({ value: 10_000n, nonce: 5n }))).body.error).toMatch(/nonce/);
    expect((await e.gen("not base64 json!")).status).toBe(400);
    expect(e.chain.transfers).toHaveLength(0);

    // the same signed permit sent twice at once settles once
    const p = await e.sign({ value: 10_000n });
    const [a, b] = await Promise.all([e.gen(p), e.gen(p)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect(e.chain.transfers).toHaveLength(1);
    expect((await e.gen(p)).status).not.toBe(202);
    expect(e.chain.transfers).toHaveLength(1);
  });

  it("checks balance and relayer gas first, and records failed transfers without credit", async () => {
    const e = await setup();
    e.chain.balances.set(e.payer.address.toLowerCase(), 5_000n);
    expect((await e.gen(await e.sign({ value: 10_000n }))).body.error).toMatch(/balance/);
    // a valid signature that never paid does not create an account
    expect((await e.db.query(`SELECT COUNT(*)::int AS n FROM users`)).rows[0]).toEqual({ n: 0 });
    e.chain.balances.set(e.payer.address.toLowerCase(), 1_000_000n);
    e.chain.setGas(10n ** 15n);
    expect((await e.gen(await e.sign({ value: 10_000n }))).status).toBe(503);
    e.chain.setGas(10n ** 18n);
    e.chain.setFailTransfer(true);
    const r = await e.gen(await e.sign({ value: 10_000n }));
    expect(r.status).toBe(402);
    expect(r.body.error).toMatch(/transfer failed/);
    const u = await ensureUser(e.db, e.payer.address);
    expect((await getBalance(e.db, u.id)).totalMicro).toBe(0n);
    const { rows } = await e.db.query(`SELECT status FROM x402_payments`);
    expect(rows).toEqual([{ status: "failed" }]);
    // payments that keep failing onchain (each costs the relayer gas) are throttled per wallet
    for (let i = 1; i < 5; i++) expect((await e.gen(await e.sign({ value: 10_000n, nonce: BigInt(i) }))).status).toBe(402);
    const t = await e.gen(await e.sign({ value: 10_000n, nonce: 5n }));
    expect(t.status).toBe(429);
    expect((await e.db.query(`SELECT COUNT(*)::int AS n FROM x402_payments`)).rows[0]).toEqual({ n: 5 });
  });

  it("checks a character before moving funds, and a training in progress does not block paying", async () => {
    const e = await setup();
    const withChar = { model: "z-image-turbo", input: { prompt: "x", character: "ch_" + "ab".repeat(12) } };
    const none = await e.gen(await e.sign({ value: 15_000n }), withChar);
    expect(none.status).toBe(404);
    const u = await ensureUser(e.db, e.payer.address);
    const notMine = await e.gen(await e.sign({ value: 15_000n }), withChar);
    expect(notMine.status).toBe(404);
    expect(e.chain.transfers).toHaveLength(0);

    await e.db.query(
      `INSERT INTO jobs (id, user_id, model, input, status, cost_micro, paid_with, provider) VALUES ($1,$2,'character-train','{}','running',1,'credits','mock')`,
      ["0x" + "77".repeat(32), u.id],
    );
    expect((await e.gen(await e.sign({ value: 10_000n }))).status).toBe(202);
  });

  it("keeps the payment as credits when the job fails", async () => {
    const e = await setup();
    e.provider.failNext = true;
    const r = await e.gen(await e.sign({ value: 10_000n }));
    expect(r.status).toBe(202);
    expect(r.body.status).toBe("failed");
    const u = await ensureUser(e.db, e.payer.address);
    expect((await getBalance(e.db, u.id)).totalMicro).toBe(10_000n);
  });

  it("settles a transfer that confirms after the request, once, and fails rows that never broadcast", async () => {
    const e = await setup();
    e.chain.setConfirmLate(true);
    const r = await e.gen(await e.sign({ value: 10_000n }));
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/Do not pay again/);
    const u = await ensureUser(e.db, e.payer.address);
    expect((await getBalance(e.db, u.id)).totalMicro).toBe(0n);
    // still pending: the sweep leaves it alone
    expect(await sweepX402(e.db, e.chain.x, 0)).toBe(0);
    const hash = [...e.chain.states.keys()][0]!;
    e.chain.states.set(hash, "success");
    expect(await sweepX402(e.db, e.chain.x, 0)).toBe(1);
    expect(await sweepX402(e.db, e.chain.x, 0)).toBe(0);
    expect((await getBalance(e.db, u.id)).totalMicro).toBe(10_000n);
    const { rows } = await e.db.query(`SELECT status, tx_hash FROM x402_payments`);
    expect(rows).toEqual([{ status: "paid", tx_hash: hash }]);

    // a claimed row with no hash (gateway died before broadcast) fails, and a late request can no longer broadcast
    await e.db.query(`INSERT INTO x402_payments (owner, nonce, value_units, model, status) VALUES ('0xabc', 7, 1, 'z-image-turbo', 'settling')`);
    expect(await sweepX402(e.db, e.chain.x, 0)).toBe(1);
    expect((await e.db.query(`SELECT status FROM x402_payments WHERE owner = '0xabc'`)).rows).toEqual([{ status: "failed" }]);
    expect((await e.db.query(`UPDATE x402_payments SET tx_hash = '0x1' WHERE owner = '0xabc' AND status = 'settling' RETURNING id`)).rows).toHaveLength(0);

    // a transfer the chain never saw fails only after the drop window
    await e.db.query(`INSERT INTO x402_payments (owner, nonce, value_units, model, status, tx_hash) VALUES ('0xdef', 1, 1, 'z-image-turbo', 'settling', '0x99')`);
    expect(await sweepX402(e.db, e.chain.x, 0)).toBe(0);
    expect(await sweepX402(e.db, e.chain.x, 0, -1)).toBe(1);
    expect((await e.db.query(`SELECT status FROM x402_payments WHERE owner = '0xdef'`)).rows).toEqual([{ status: "failed" }]);
  });

  it("pays with an EIP-3009 authorization on HyperEVM straight to the treasury", async () => {
    const e = await setup();
    const r = await e.gen(await e.signExact({ value: 10_000n }));
    expect(r.status).toBe(202);
    expect(r.body.status).toBe("done");
    expect(JSON.parse(Buffer.from(r.header!, "base64").toString())).toMatchObject({ success: true, network: "eip155:999", payer: e.payer.address.toLowerCase() });
    expect(e.hyper.transfers).toEqual([{ from: e.payer.address.toLowerCase(), to: TREASURY.toLowerCase(), value: 10_000n }]);
    expect(e.chain.transfers).toHaveLength(0);
    const { rows } = await e.db.query(`SELECT network, status FROM x402_payments`);
    expect(rows).toEqual([{ network: "eip155:999", status: "paid" }]);
    const st = (await (await e.app.request("/x402")).json()) as { networks: { network: string; paused: boolean }[] };
    expect(st.networks.map((n) => [n.network, n.paused])).toEqual([["eip155:999", false], ["eip155:99901", false]]);
  });

  it("refuses HyperEVM authorizations that pay someone else, the wrong amount, another chain, bad windows or a reused nonce", async () => {
    const e = await setup();
    const other = privateKeyToAccount(generatePrivateKey());
    const now = Math.floor(Date.now() / 1000);
    expect((await e.gen(await e.signExact({ value: 10_000n, to: other.address }))).body.error).toMatch(/payTo/);
    expect((await e.gen(await e.signExact({ value: 9_999n }))).body.error).toMatch(/exactly 10000/);
    expect((await e.gen(await e.signExact({ value: 10_000n, chainId: 99901 }))).body.error).toMatch(/signature/);
    expect((await e.gen(await e.signExact({ value: 10_000n, signer: other }))).body.error).toMatch(/signature/);
    expect((await e.gen(await e.signExact({ value: 10_000n, validAfter: BigInt(now + 60) }))).body.error).toMatch(/not valid yet/);
    expect((await e.gen(await e.signExact({ value: 10_000n, validBefore: BigInt(now + 5) }))).body.error).toMatch(/validBefore/);
    expect((await e.gen(await e.signExact({ value: 10_000n, validBefore: BigInt(now + 7200) }))).body.error).toMatch(/validBefore/);
    // a permit-shaped payload on the HyperEVM network, and an unknown network, are both refused
    const wrong = JSON.parse(Buffer.from(await e.sign({ value: 10_000n }), "base64").toString());
    expect((await e.gen(Buffer.from(JSON.stringify({ ...wrong, network: "eip155:999" })).toString("base64"))).status).toBe(402);
    expect((await e.gen(Buffer.from(JSON.stringify({ ...wrong, network: "eip155:1" })).toString("base64"))).body.error).toMatch(/unsupported/);
    expect(e.hyper.transfers).toHaveLength(0);

    const nonce = `0x${"00".repeat(32)}` as Hex;
    const p = await e.signExact({ value: 10_000n, nonce });
    const [a, b] = await Promise.all([e.gen(p), e.gen(p)]);
    expect([a.status, b.status].sort()).toEqual([202, 409]);
    expect((await e.gen(p)).status).toBe(409);
    expect(e.hyper.transfers).toHaveLength(1);
    // the same number as an Elysium permit nonce is a different payment, not a replay
    expect((await e.gen(await e.sign({ value: 10_000n, nonce: 0n }))).status).toBe(202);
    expect(e.chain.transfers).toHaveLength(1);
  });

  it("validates input before asking for money, and stays off without configuration", async () => {
    const e = await setup();
    expect((await e.gen(undefined, { model: "z-image-turbo", input: {} })).status).toBe(400);
    expect((await e.gen(undefined, { model: "nope", input: {} })).status).toBe(404);
    const off = buildApp(e.ctx, async () => true);
    expect((await off.request("/x402/generate", { method: "POST", body: "{}" })).status).toBe(404);
    expect(await (await off.request("/x402")).json()).toEqual({ enabled: false });
    expect((await e.app.request(`/x402/jobs/0x${"ab".repeat(32)}`)).status).toBe(404);
  });
});
