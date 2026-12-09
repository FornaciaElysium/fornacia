import { beforeEach, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uploadToken, sniff } from "../src/files.ts";
import { StandardMerkleTree } from "@openzeppelin/merkle-tree";
import { encodeAbiParameters, keccak256, verifyMessage, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { buildApp } from "../src/app.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { openDb, type Db } from "../src/db.ts";
import { expireOutputs, type Ctx } from "../src/jobs.ts";
import { charge, credit, ensureUser, getBalance, InsufficientCredits, refundCharge } from "../src/ledger.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { publicError, RunPodProvider } from "../src/providers/runpod.ts";
import { burnBatch, pendingBurn } from "../src/workers/burner.ts";
import { bookDeposit, depositCredits } from "../src/workers/indexer.ts";
import { mul1e18 } from "../src/workers/oracle.ts";
import { applyTransfers } from "../src/workers/tokenIndexer.ts";
import { tierOf } from "../src/tiers.ts";
import { LEAF_TYPES, receiptProof, sealHours } from "../src/workers/receipts.ts";
import { recomputeThresholds, tokensFor, effective, loadThresholds } from "../src/tiers.ts";
import { modelById } from "../src/models.ts";

const cfgBase = loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" });
const E18 = 10n ** 18n;
const nowSec = () => Math.floor(Date.now() / 1000);

/** Mint `whole` tokens to `wallet` as if it happened `agoSec` seconds ago. */
async function giveTokens(db: Db, wallet: string, whole: bigint, agoSec = 2 * 86400) {
  await applyTransfers(db, [{ from: "0x0000000000000000000000000000000000000000", to: wallet, value: whole * E18, ts: nowSec() - agoSec }]);
}
/** Record a token price sample (USD per token) at `agoSec` seconds ago. */
async function priceSample(db: Db, usd: string, agoSec = 0) {
  const ts = new Date((nowSec() - agoSec) * 1000).toISOString();
  await db.query(`INSERT INTO token_prices (ts, usd_1e18, hype_usd, token_in_hype) VALUES ($1,$2,'1',$3)`, [ts, mul1e18(usd, "1").toString(), usd]);
}

async function setup(over: Partial<Config> = {}) {
  const cfg = { ...cfgBase, FILES_DIR: await mkdtemp(join(tmpdir(), "gw-files-")), PUBLIC_ORIGIN: "https://gw.test", ...over };
  const db = await openDb("memory://");
  const provider = new MockProvider();
  let healthy = true;
  const ctx: Ctx = { db, cfg, provider, tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => healthy };
  const app = buildApp(ctx, ({ address, message, signature }) => verifyMessage({ address, message, signature }));
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { cfg, db, provider, ctx, call, setHealthy: (v: boolean) => (healthy = v) };
}

async function login(env: Awaited<ReturnType<typeof setup>>, key: Hex = generatePrivateKey()) {
  const account = privateKeyToAccount(key);
  const { body: n } = await env.call("POST", "/v1/auth/nonce");
  const message = createSiweMessage({
    address: account.address,
    chainId: 99901,
    domain: "app.test",
    nonce: n.nonce,
    uri: "https://app.test",
    version: "1",
    statement: n.statement,
  });
  const signature = await account.signMessage({ message });
  const res = await env.call("POST", "/v1/auth/verify", { message, signature });
  expect(res.status).toBe(200);
  return { token: res.body.token as string, wallet: account.address.toLowerCase(), message, signature };
}

const userId = async (db: Db, wallet: string) => (await ensureUser(db, wallet)).id;

describe("ledger", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openDb("memory://");
  });

  it("credits idempotently and spends the token bucket first", async () => {
    const u = await ensureUser(db, "0x00000000000000000000000000000000000000aa");
    expect(await credit(db, u.id, "deposit", "tx1:0", 1_000_000n)).toBe(true);
    expect(await credit(db, u.id, "deposit", "tx1:0", 1_000_000n)).toBe(false);
    await credit(db, u.id, "deposit", "tx2:0", 2_000_000n, 400n); // $2 of token credits backed by 400 units

    const c = await db.tx((q) => charge(q, u.id, "job:a", 2_500_000n));
    expect(c.tokenMicro).toBe(2_000_000n);
    expect(c.burnUnits).toBe(400n); // bucket emptied => all units
    let b = await getBalance(db, u.id);
    expect(b.stableMicro).toBe(500_000n);
    expect(b.tokenMicro).toBe(0n);

    await db.tx((q) => refundCharge(q, u.id, "job:a", 2_500_000n, c));
    b = await getBalance(db, u.id);
    expect(b.totalMicro).toBe(3_000_000n);
    expect(b.tokenUnits).toBe(400n);
  });

  it("splits token units pro rata on partial use", async () => {
    const u = await ensureUser(db, "0x00000000000000000000000000000000000000bb");
    await credit(db, u.id, "deposit", "t:0", 4_000_000n, 1_000n);
    const c = await db.tx((q) => charge(q, u.id, "job:b", 1_000_000n));
    expect(c.burnUnits).toBe(250n);
  });

  it("refuses to overdraw", async () => {
    const u = await ensureUser(db, "0x00000000000000000000000000000000000000cc");
    await expect(db.tx((q) => charge(q, u.id, "job:c", 1n))).rejects.toBeInstanceOf(InsufficientCredits);
  });
});

describe("deposits", () => {
  it("prices HYPE, USDC and token deposits with bonuses", () => {
    const cfg = { ...cfgBase, CREDIT_BONUS_BPS: 0, TOKEN_PAY_BONUS_BPS: 1500 };
    // 2 HYPE at $40 = $80
    expect(depositCredits(cfg, 2n * 10n ** 18n, { decimals: 18, price1e18: 40n * 10n ** 18n, isProjectToken: false })).toBe(80_000_000n);
    // 25 USDC = $25
    expect(depositCredits(cfg, 25_000_000n, { decimals: 6, price1e18: 10n ** 18n, isProjectToken: false })).toBe(25_000_000n);
    // 1M tokens at $0.00001 = $10, +15% = $11.5
    expect(depositCredits(cfg, 10n ** 24n, { decimals: 18, price1e18: 10n ** 13n, isProjectToken: true })).toBe(11_500_000n);
  });

  it("books a log once, by deposit tag or by payer", async () => {
    const env = await setup();
    const tagged = await ensureUser(env.db, "0x00000000000000000000000000000000000000dd");
    const log = {
      txHash: ("0x" + "11".repeat(32)) as Hex,
      logIndex: 3,
      blockNumber: 10n,
      payer: "0x00000000000000000000000000000000000000ee" as const,
      asset: "0x0000000000000000000000000000000000000000" as const,
      amount: 10n ** 18n,
      account: tagged.depositTag as Hex,
    };
    const priced = { decimals: 18, price1e18: 40n * 10n ** 18n, isProjectToken: false };
    expect(await bookDeposit(env.db, env.cfg, log, priced)).toBe(true);
    expect(await bookDeposit(env.db, env.cfg, log, priced)).toBe(false);
    expect((await getBalance(env.db, tagged.id)).totalMicro).toBe(40_000_000n);

    // zero account => credit the payer's wallet
    await bookDeposit(env.db, env.cfg, { ...log, logIndex: 4, account: ("0x" + "00".repeat(32)) as Hex }, priced);
    const payer = await ensureUser(env.db, log.payer);
    expect((await getBalance(env.db, payer.id)).totalMicro).toBe(40_000_000n);
  });
});

describe("API", () => {
  it("rejects bad sign-ins and replayed nonces", async () => {
    const env = await setup();
    const s = await login(env);
    const replay = await env.call("POST", "/v1/auth/verify", { message: s.message, signature: s.signature });
    expect(replay.status).toBe(401);

    const other = privateKeyToAccount(generatePrivateKey());
    const { body: n } = await env.call("POST", "/v1/auth/nonce");
    const message = createSiweMessage({ address: other.address, chainId: 99901, domain: "evil.test", nonce: n.nonce, uri: "https://evil.test", version: "1" });
    const bad = await env.call("POST", "/v1/auth/verify", { message, signature: await other.signMessage({ message }) });
    expect(bad.status).toBe(401);

    expect((await env.call("GET", "/v1/me")).status).toBe(401);
  });

  it("signs out on the server, one session or every device", async () => {
    const env = await setup();
    const key = generatePrivateKey();
    const a = await login(env, key);
    const b = await login(env, key); // same wallet, second device
    expect((await env.call("GET", "/v1/me", undefined, a.token)).status).toBe(200);
    expect((await env.call("POST", "/v1/auth/logout", undefined, a.token)).status).toBe(204);
    expect((await env.call("GET", "/v1/me", undefined, a.token)).status).toBe(401);
    expect((await env.call("GET", "/v1/me", undefined, b.token)).status).toBe(200);

    const c = await login(env, key);
    const other = await login(env); // another wallet is untouched
    const all = await env.call("POST", "/v1/auth/logout-all", undefined, c.token);
    expect(all.status).toBe(200);
    expect(all.body.ended).toBe(2);
    expect((await env.call("GET", "/v1/me", undefined, b.token)).status).toBe(401);
    expect((await env.call("GET", "/v1/me", undefined, c.token)).status).toBe(401);
    expect((await env.call("GET", "/v1/me", undefined, other.token)).status).toBe(200);

    // an API key cannot end sessions
    const k = await env.call("POST", "/v1/keys", { label: "bot" }, other.token);
    expect((await env.call("POST", "/v1/auth/logout-all", undefined, k.body.key)).status).toBe(403);
    expect((await env.call("GET", "/v1/me", undefined, other.token)).status).toBe(200);
  });

  it("generates with credits, refunds on failure", async () => {
    const env = await setup();
    const s = await login(env);
    const uid = await userId(env.db, s.wallet);

    const broke = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat" } }, s.token);
    expect(broke.status).toBe(402);

    await credit(env.db, uid, "deposit", "seed", 1_000_000n);
    const ok = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat" } }, s.token);
    expect(ok.status).toBe(202);
    expect(ok.body.status).toBe("done");
    expect(ok.body.paidWith).toBe("credits");
    expect((await env.call("GET", "/v1/me", undefined, s.token)).body.balanceUsd).toBe("0.990000");

    env.provider.failNext = true;
    const failed = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a dog" } }, s.token);
    expect(failed.body.status).toBe("failed");
    expect((await env.call("GET", "/v1/me", undefined, s.token)).body.balanceUsd).toBe("0.990000");

    const invalid = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "" } }, s.token);
    expect(invalid.status).toBe(400);
    const unknown = await env.call("POST", "/v1/generate", { model: "nope", input: {} }, s.token);
    expect(unknown.status).toBe(404);
  });

  it("gives tier holders free outputs, capped globally, and pauses them when the provider is low", async () => {
    const env = await setup({ GLOBAL_DAILY_FREE_MICRO: 24_000 }); // two flux-schnell outputs at $0.012
    await priceSample(env.db, "0.0001");
    await recomputeThresholds(env.db, env.cfg);
    const s = await login(env);
    await giveTokens(env.db, s.wallet, 300_000n); // $30 > $25 holder line
    const gen = () => env.call("POST", "/v1/generate", { model: "flux-schnell", input: { prompt: "x" } }, s.token);

    expect((await gen()).body.paidWith).toBe("free");
    expect((await gen()).body.paidWith).toBe("free");
    expect((await gen()).status).toBe(402); // global $0.024 budget used, no credits

    const s2 = await login(env);
    await giveTokens(env.db, s2.wallet, 300_000n);
    env.setHealthy(false);
    expect((await env.call("POST", "/v1/generate", { model: "flux-schnell", input: { prompt: "x" } }, s2.token)).status).toBe(402);

    // video is never free
    env.setHealthy(true);
    expect((await env.call("POST", "/v1/generate", { model: "wan-video-small", input: { prompt: "x" } }, s2.token)).status).toBe(402);
  });

  it("API keys authenticate, respect the daily cap and cannot manage keys", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 10_000_000n);
    const k = await env.call("POST", "/v1/keys", { label: "bot", dailyCapUsd: 0.024 }, s.token);
    expect(k.status).toBe(201);
    expect(k.body.key).toMatch(/^gpk_/);

    const gen = () => env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, k.body.key);
    expect((await gen()).status).toBe(202);
    expect((await gen()).status).toBe(202);
    expect((await gen()).status).toBe(429); // 0.010 * 3 > 0.024

    expect((await env.call("GET", "/v1/keys", undefined, k.body.key)).status).toBe(403);
    expect((await env.call("DELETE", `/v1/keys/${k.body.id}`, undefined, s.token)).status).toBe(204);
    expect((await gen()).status).toBe(401);
  });

  it("does not show one user's job to another", async () => {
    const env = await setup();
    const a = await login(env);
    const b = await login(env);
    await credit(env.db, await userId(env.db, a.wallet), "deposit", "seed", 1_000_000n);
    const job = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" } }, a.token);
    expect((await env.call("GET", `/v1/jobs/${job.body.id}`, undefined, b.token)).status).toBe(404);
    expect((await env.call("GET", `/v1/jobs/${job.body.id}`, undefined, a.token)).status).toBe(200);
  });
});

describe("receipts and burns", () => {
  it("seals finished hours into a Merkle root that matches the Solidity leaf", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 1_000_000n);
    const job = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" } }, s.token);

    const later = Math.floor(Date.now() / 1000) + 3600;
    const sealed = await sealHours(env.db, env.cfg, null, later);
    expect(sealed.length).toBe(1);

    const p = await receiptProof(env.db, job.body.id, await userId(env.db, s.wallet));
    expect(p?.sealed).toBe(true);
    if (!p?.sealed) return;
    expect(StandardMerkleTree.verify(p.root, LEAF_TYPES, p.leaf, p.proof)).toBe(true);

    // Same leaf as UsageReceipts.sol: keccak256(bytes.concat(keccak256(abi.encode(...))))
    const enc = encodeAbiParameters(
      LEAF_TYPES.map((type) => ({ type })),
      p.leaf.map((v: string, i: number) => (LEAF_TYPES[i] === "uint256" || LEAF_TYPES[i] === "uint64" ? BigInt(v) : v)),
    );
    const solLeaf = keccak256(keccak256(enc));
    expect(solLeaf).toBe(StandardMerkleTree.of([p.leaf], LEAF_TYPES).leafHash(p.leaf));
  });

  it("releases token units for burning only when jobs succeed", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "tok", 1_000_000n, 1_000n);

    env.provider.failNext = true;
    await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    expect((await pendingBurn(env.db)).units).toBe(0n);

    await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    expect((await pendingBurn(env.db)).units).toBe(10n); // $0.010 of $1 => 1% of 1000 units

    // without a chain client nothing is claimed: the units wait for a real burn
    expect(await burnBatch(env.db, env.cfg, null)).toBe(0n);
    expect((await pendingBurn(env.db)).units).toBe(10n);
  });
});

describe("adapters", () => {
  it("multiplies decimal prices exactly", () => {
    expect(mul1e18("0.0000000035", "40")).toBe(140_000_000_000n); // 1.4e-7 USD
    expect(mul1e18("1.5", "2")).toBe(3n * 10n ** 18n);
  });

  it("maps RunPod responses", async () => {
    const calls: string[] = [];
    const fake = (async (url: string | URL, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)}`);
      const u = String(url);
      const body = u.endsWith("/run") ? { id: "abc", status: "IN_QUEUE" } : { status: "COMPLETED", output: { url: "x" }, executionTime: 900 };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const rp = new RunPodProvider("k", { "flux-schnell": "ep1" }, fake);
    const bodies: string[] = [];
    const rp2 = new RunPodProvider("k", { "flux-schnell": "ep1" }, (async (url: string | URL, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ""));
      return fake(url, init);
    }) as typeof fetch);
    const ref = await rp2.submit("flux-schnell", { prompt: "x" }, { jobId: "0xabc", upload: { url: "https://gw/v1/upload/0xabc", token: "t" } });
    expect(ref).toBe("ep1:abc");
    expect(JSON.parse(bodies[0]!).input).toEqual({ model: "flux-schnell", prompt: "x", _job: { id: "0xabc", upload: { url: "https://gw/v1/upload/0xabc", token: "t" } } });
    calls.length = 0;
    expect(await rp.status(ref)).toEqual({ state: "done", output: { url: "x" }, gpuMs: 900 });
    expect(calls).toEqual(["GET https://api.runpod.ai/v2/ep1/status/abc"]);
    await rp.submit("flux-schnell", { prompt: "x" }, { jobId: "0x1" });
    calls.length = 1;
    await expect(rp.submit("z-image-turbo", {}, { jobId: "0x2" })).rejects.toThrow(/no RunPod endpoint/);
  });
});

describe("holder tiers", () => {
  it("turns USD lines into token amounts, rounding up", () => {
    expect(tokensFor(25, 10n ** 14n)).toBe(250_000n); // $25 at $0.0001
    expect(tokensFor(1000, 10n ** 14n)).toBe(10_000_000n);
    expect(tokensFor(25, 3n * 10n ** 14n)).toBe(83_334n); // 83,333.33 -> 83,334
  });

  it("sets thresholds by itself from the average price, and none before any price", async () => {
    const env = await setup();
    expect(await recomputeThresholds(env.db, env.cfg)).toBeNull(); // pre-launch: nothing to go on
    await priceSample(env.db, "0.0001", 3 * 86400);
    await priceSample(env.db, "0.0003", 3600);
    const t = await recomputeThresholds(env.db, env.cfg);
    expect(t?.priceUsd1e18).toBe(2n * 10n ** 14n); // average $0.0002
    expect(t?.holder).toBe(125_000n);
    expect(t?.pro).toBe(1_250_000n);
    expect(t?.elite).toBe(5_000_000n);
    expect((await env.call("GET", "/v1/tiers")).body.tiers.map((x: { tokens: string }) => x.tokens)).toEqual(["0", "125000", "1250000", "5000000"]);
  });

  it("only counts tokens held for the whole window, and drops at once after a sale", async () => {
    const env = await setup();
    await priceSample(env.db, "0.0001");
    await recomputeThresholds(env.db, env.cfg); // holder 250k, pro 2.5M, elite 10M
    const w = "0x00000000000000000000000000000000000000f1";

    await giveTokens(env.db, w, 20_000_000n, 3600); // bought an hour ago
    expect((await tierOf(env.db, env.cfg, w)).tier).toBe("none");

    const old = "0x00000000000000000000000000000000000000f2";
    await giveTokens(env.db, old, 3_000_000n, 2 * 86400);
    let t = await tierOf(env.db, env.cfg, old);
    expect(t.tier).toBe("pro");
    expect(t.next).toEqual({ tier: "elite", tokensMore: 7_000_000n });

    // sells most of it: the lowest balance in the window now decides
    await applyTransfers(env.db, [{ from: old, to: "0x00000000000000000000000000000000000000f3", value: 2_900_000n * E18, ts: nowSec() - 60 }]);
    t = await tierOf(env.db, env.cfg, old);
    expect(t.tier).toBe("none");
  });

  it("keeps the old, lower lines for the grace period after the price falls", async () => {
    const env = await setup();
    const day = 86400;
    await priceSample(env.db, "0.0001", 10 * day);
    await recomputeThresholds(env.db, env.cfg, nowSec() - 10 * day + 60); // holder = 250k
    // price halves; new average only sees the new samples
    await priceSample(env.db, "0.00005", 60);
    await recomputeThresholds(env.db, env.cfg); // holder = 500k
    const s = (await loadThresholds(env.db))!;
    expect(s.current.holder).toBe(500_000n);
    expect(effective(s, env.cfg, nowSec()).holder).toBe(250_000n); // grace
    expect(effective(s, env.cfg, nowSec() + 8 * day).holder).toBe(500_000n); // after grace

    const w = "0x00000000000000000000000000000000000000f4";
    await giveTokens(env.db, w, 300_000n);
    expect((await tierOf(env.db, env.cfg, w)).tier).toBe("holder");
  });

  it("refuses models without a GPU endpoint before charging, and lists them as unavailable", async () => {
    const env = await setup();
    const s = await login(env);
    const uid = await userId(env.db, s.wallet);
    await credit(env.db, uid, "deposit", "seed", 1_000_000n);
    env.provider.supports = (m: string) => m !== "flux-schnell";

    const listed = await env.call("GET", "/v1/models");
    const avail = Object.fromEntries(listed.body.models.map((m: { id: string; available: boolean }) => [m.id, m.available]));
    expect(avail["flux-schnell"]).toBe(false);
    expect(avail["z-image-turbo"]).toBe(true);

    // the GPU catalogue is public even while rental is closed
    const gpus = (await env.call("GET", "/v1/gpus")).body;
    expect(gpus.open).toBe(false);
    expect(gpus.gpus.length).toBeGreaterThan(5);
    expect(gpus.gpus[0]).toEqual({ id: "rtx3090", title: "RTX 3090", vramGb: 24, class: "consumer", priceUsdHr: "0.65" });

    const res = await env.call("POST", "/v1/generate", { model: "flux-schnell", input: { prompt: "x" }, useFree: false }, s.token);
    expect(res.status).toBe(503);
    expect((await env.call("GET", "/v1/me", undefined, s.token)).body.balanceUsd).toBe("1.000000");
    expect((await env.call("GET", "/v1/jobs", undefined, s.token)).body.jobs).toHaveLength(0);

    expect(new RunPodProvider("k", { "z-image-turbo": "ep" }).supports("z-image-turbo")).toBe(true);
    expect(new RunPodProvider("k", { "z-image-turbo": "ep" }).supports("flux-schnell")).toBe(false);
  });

  it("enforces concurrency, rate limit and early access by tier", async () => {
    const env = await setup();
    await priceSample(env.db, "0.0001");
    await recomputeThresholds(env.db, env.cfg);
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 10_000_000n);

    // public tier: 1 job at a time. Hold a job open by making the provider report "running".
    env.provider.submit = async () => "held";
    env.provider.status = async () => ({ state: "running" });
    const first = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    expect(first.body.status).toBe("running");
    const second = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    expect(second.status).toBe(429);

    // early access: Pro and Elite only
    const spec = modelById.get("trellis-3d")!;
    spec.earlyAccessUntil = new Date(Date.now() + 86400_000).toISOString();
    try {
      const s2 = await login(env);
      await credit(env.db, await userId(env.db, s2.wallet), "deposit", "seed2", 10_000_000n);
      const r = await env.call("POST", "/v1/generate", { model: "trellis-3d", input: { imageUrl: "https://example.com/a.png" } }, s2.token);
      expect(r.status).toBe(403);
      await giveTokens(env.db, s2.wallet, 3_000_000n); // $300 => pro
      const ok = await env.call("POST", "/v1/generate", { model: "trellis-3d", input: { imageUrl: "https://example.com/a.png" } }, s2.token);
      expect(ok.status).toBe(202);
      expect((await env.call("GET", "/v1/me", undefined, s2.token)).body.tier.tier).toBe("pro");
    } finally {
      delete spec.earlyAccessUntil;
    }

    // public tier: 20 requests per minute
    let limited = 0;
    for (let i = 0; i < 25; i++) if ((await env.call("GET", "/v1/jobs", undefined, s.token)).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
  });

  it("stores the indexer cursor together with the balances", async () => {
    const env = await setup();
    await applyTransfers(env.db, [], 123n);
    expect((await env.db.query(`SELECT v FROM kv WHERE k='token.block'`)).rows[0]?.v).toBe("123");
  });
});

describe("config", () => {
  it("treats empty values as unset", () => {
    const c = loadConfig({ TOKEN_START_BLOCK: "", CREDITS_ADDRESS: "", TOKEN_ADDRESS: "  " });
    expect(c.TOKEN_START_BLOCK).toBeUndefined();
    expect(c.CREDITS_ADDRESS).toBeUndefined();
    expect(c.TOKEN_ADDRESS).toBeUndefined();
    expect(loadConfig({ TOKEN_START_BLOCK: "20093115" }).TOKEN_START_BLOCK).toBe(20093115n);
  });
});

describe("provider errors shown to users", () => {
  it("drops tracebacks and keeps one short line", () => {
    const raw = JSON.stringify({ error_type: "<class 'urllib.error.HTTPError'>", error_message: "HTTP Error 404: Not Found", error_traceback: 'Traceback (most recent call last):\n  File "/app/handler.py"' });
    expect(publicError(raw, "FAILED")).toBe("HTTP Error 404: Not Found");
    expect(publicError('Traceback (most recent call last):\n  File "/x.py", line 1', "FAILED")).toBe("internal error");
    expect(publicError("first line\nsecond line", "FAILED")).toBe("first line");
    expect(publicError("could not download voiceUrl: HTTP 404", "FAILED")).toBe("could not download voiceUrl: HTTP 404");
    expect(publicError(undefined, "TIMED_OUT")).toBe("timed out");
    expect(publicError("x".repeat(500), "FAILED").length).toBe(200);
  });
});

describe("result files", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
  const rel = (url: string) => url.replace("https://gw.test", "");

  it("recognises our output formats", () => {
    expect(sniff(PNG).ext).toBe("png");
    expect(sniff(Buffer.from("RIFF\x00\x00\x00\x00WAVEfmt ", "latin1")).ext).toBe("wav");
    expect(sniff(Buffer.from("\x00\x00\x00\x18ftypmp42", "latin1")).ext).toBe("mp4");
    expect(sniff(Buffer.from("glTF\x02\x00\x00\x00", "latin1")).ext).toBe("glb");
    expect(sniff(Buffer.from("hello")).ext).toBe("bin");
  });

  it("moves base64 results to disk and serves them through signed links only", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 1_000_000n);
    env.provider.nextOutput = { image_base64: PNG.toString("base64"), seed: 42 };
    const job = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    expect(job.body.status).toBe("done");
    expect(job.body.output).toEqual({ seed: 42 }); // the big string is gone from the row
    expect(job.body.files).toHaveLength(1);
    const f = job.body.files[0];
    expect(f).toMatchObject({ name: "image.png", bytes: PNG.length, contentType: "image/png" });

    const app = buildApp(env.ctx, async () => true);
    const ok = await app.request(rel(f.url));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await ok.arrayBuffer()).equals(PNG)).toBe(true);

    expect((await app.request(rel(f.url).replace(/sig=[^&]+/, "sig=AAAA"))).status).toBe(403);
    expect((await app.request(rel(f.url).replace(/exp=\d+/, "exp=1"))).status).toBe(403);
    expect((await app.request(`/v1/files/${job.body.id}/..%2Fsecret?exp=9999999999&sig=x`)).status).toBe(404);
  });

  it("accepts worker uploads only with the job's token and while it runs", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 1_000_000n);
    let finish = false;
    env.provider.submit = async () => "held";
    env.provider.status = async () => (finish ? { state: "done", output: { frames: 81 } } : { state: "running" });
    const job = await env.call("POST", "/v1/generate", { model: "wan-video-small", input: { prompt: "x" }, useFree: false }, s.token);
    const id = job.body.id as string;
    const app = buildApp(env.ctx, async () => true);
    const put = (token: string, name = "video.mp4") =>
      app.request(`/v1/upload/${id}/${name}`, { method: "PUT", headers: { "x-upload-token": token }, body: Buffer.from("\x00\x00\x00\x18ftypmp42", "latin1") });

    expect((await put("wrong")).status).toBe(403);
    // path traversal never reaches the upload handler (the URL is normalised first) and writes nothing
    expect((await put(uploadToken(env.cfg, id), "../x.mp4")).status).not.toBe(201);
    expect((await put(uploadToken(env.cfg, id), "..%2Fx.mp4")).status).toBe(400);
    expect((await put(uploadToken(env.cfg, id), "Bad Name.mp4")).status).toBe(400);
    expect((await put(uploadToken(env.cfg, id))).status).toBe(201);

    finish = true;
    const done = await env.call("GET", `/v1/jobs/${id}`, undefined, s.token);
    expect(done.body.status).toBe("done");
    expect(done.body.output).toEqual({ frames: 81 });
    expect(done.body.files.map((x: { name: string }) => x.name)).toEqual(["video.mp4"]);
    expect((await put(uploadToken(env.cfg, id), "late.mp4")).status).toBe(409); // job no longer running
  });

  it("expires old outputs, removes their files and orphan folders, keeps fresh ones", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 1_000_000n);
    const make = async () => {
      env.provider.nextOutput = { image_base64: PNG.toString("base64") };
      return (await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token)).body;
    };
    const old = await make();
    const fresh = await make();
    await env.db.query(`UPDATE jobs SET finished_at = now() - interval '31 days' WHERE id = $1`, [old.id]);
    const orphan = "0x" + "ab".repeat(32);
    await mkdir(join(env.cfg.FILES_DIR, orphan), { recursive: true });

    expect(await expireOutputs(env.ctx)).toEqual({ marked: 1, removed: 2 });
    const o = await env.call("GET", `/v1/jobs/${old.id}`, undefined, s.token);
    expect(o.body.files).toEqual([]);
    expect(o.body.output).toMatchObject({ expired: true });
    expect(existsSync(join(env.cfg.FILES_DIR, old.id))).toBe(false);
    expect(existsSync(join(env.cfg.FILES_DIR, orphan))).toBe(false);

    const f = await env.call("GET", `/v1/jobs/${fresh.id}`, undefined, s.token);
    expect(f.body.files).toHaveLength(1);
    expect((await buildApp(env.ctx, async () => true).request(rel(f.body.files[0].url))).status).toBe(200);
    expect(await expireOutputs(env.ctx)).toEqual({ marked: 0, removed: 0 }); // idempotent
  });
});

describe("agents: MCP, quote, skill.md, OpenAPI", () => {
  it("serves MCP tools that act for the API key's wallet and report problems as tool errors", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 30_000n);
    const k = (await env.call("POST", "/v1/keys", { label: "agent" }, s.token)).body.key as string;
    const rpc = (method: string, params: unknown = {}, id: number | null = 1, token: string | null = k) =>
      env.call("POST", "/mcp", { jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params }, token ?? undefined);

    expect((await rpc("initialize", {}, 1, null)).status).toBe(401);
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(init.body.result.protocolVersion).toBe("2025-06-18");
    expect(init.body.result.capabilities.tools).toBeTruthy();
    expect((await rpc("notifications/initialized", {}, null)).status).toBe(202);

    const names = (await rpc("tools/list")).body.result.tools.map((t: { name: string }) => t.name);
    expect(names).toContain("generate");
    expect(names).not.toContain("rent_gpu"); // GPU rental is off here

    const call = async (name: string, args: unknown) => (await rpc("tools/call", { name, arguments: args })).body.result;
    const q = await call("estimate_price", { model: "z-image-turbo", input: { prompt: "x" } });
    expect(q.structuredContent.priceUsd).toBe("0.010000");

    const job = await call("generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false });
    expect(job.isError).toBeUndefined();
    expect(job.structuredContent.status).toBe("done");
    expect((await call("get_account", {})).structuredContent.balanceUsd).toBe("0.020000");
    expect((await call("get_job", { id: job.structuredContent.id })).structuredContent.id).toBe(job.structuredContent.id);

    const bad = await call("generate", { model: "z-image-turbo", input: {} });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toMatch(/prompt/);
    const poor = await call("generate", { model: "trellis-3d", input: { imageUrl: "https://example.com/a.png" } });
    expect(poor.isError).toBe(true);
    expect(poor.content[0].text).toMatch(/insufficient credits/);

    expect((await rpc("tools/call", { name: "nope", arguments: {} })).body.error.code).toBe(-32602);
    expect((await rpc("resources/list")).body.error.code).toBe(-32601);
    expect((await env.call("GET", "/mcp")).status).toBe(405);
    const fromSite = await buildApp(env.ctx, async () => true).request("/mcp", {
      method: "POST",
      headers: { origin: "https://evil.example", authorization: `Bearer ${k}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(fromSite.status).toBe(403);
  });

  it("quotes prices without an account and publishes skill.md and OpenAPI", async () => {
    const env = await setup();
    expect((await env.call("POST", "/v1/quote", { model: "chatterbox-tts", input: { text: "a".repeat(1001) } })).body.priceUsd).toBe("0.040000");
    expect((await env.call("POST", "/v1/quote", { model: "nope", input: {} })).status).toBe(404);
    expect((await env.call("POST", "/v1/quote", { model: "wan-video-small", input: { prompt: "x", seconds: 9 } })).status).toBe(400);

    const models = (await env.call("GET", "/v1/models")).body.models;
    expect(models.find((m: { id: string }) => m.id === "wan-video-small").inputSchema.properties.seconds.maximum).toBe(5);

    const app = buildApp(env.ctx, async () => true);
    const skill = await app.request("/skill.md");
    expect(skill.headers.get("content-type")).toMatch(/markdown/);
    const text = await skill.text();
    expect(text).toContain("https://gw.test/mcp");
    expect(text).not.toMatch(/gpk_[A-Za-z0-9]{8}/); // never a real key

    const spec = (await env.call("GET", "/v1/openapi.json")).body;
    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/v1/generate"].post.requestBody.content["application/json"].schema.oneOf).toHaveLength(models.length);
  });
});

describe("public stats", () => {
  it("counts finished outputs and paid revenue, and lists onchain proofs only once they have a tx", async () => {
    const env = await setup();
    const s = await login(env);
    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 1_000_000n);
    await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    env.provider.failNext = true;
    await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "x" }, useFree: false }, s.token);
    await env.db.query(`INSERT INTO burns (batch_id, units, ledger_upto, tx_hash) VALUES ('a', '1500000000000000000', 1, '0xabc'), ('b', '9', 2, NULL)`);

    const st = (await env.call("GET", "/v1/stats")).body;
    expect(st.outputs).toMatchObject({ total: 1, free: 0, paidUsd: "0.01", byModel: { "z-image-turbo": 1 } });
    expect(st.burned).toEqual({ batches: 1, tokens: "1.5000", lastTx: "0xabc" });
    expect(st.receipts.last).toBeNull();
    expect(st.chain.chainId).toBe(99901);
  });
});

describe("request hardening", () => {
  it("refuses oversized bodies and clamps list limits", async () => {
    const env = await setup({ MAX_UPLOAD_MB: 1 });
    const s = await login(env);
    const big = await env.call("POST", "/v1/quote", { model: "z-image-turbo", input: { prompt: "x".repeat(300 * 1024) } });
    expect(big.status).toBe(413);
    for (const l of ["-5", "0", "abc", "100000"]) expect((await env.call("GET", `/v1/jobs?limit=${l}`, undefined, s.token)).status).toBe(200);

    await credit(env.db, await userId(env.db, s.wallet), "deposit", "seed", 1_000_000n);
    env.provider.submit = async () => "held";
    env.provider.status = async () => ({ state: "running" });
    const id = (await env.call("POST", "/v1/generate", { model: "wan-video-small", input: { prompt: "x" }, useFree: false }, s.token)).body.id;
    const app = buildApp(env.ctx, async () => true);
    // chunked: no content-length header, so only the streaming limit can stop it
    const chunks = new ReadableStream({
      start(ctl) {
        for (let i = 0; i < 3; i++) ctl.enqueue(new Uint8Array(512 * 1024));
        ctl.close();
      },
    });
    const res = await app.request(`/v1/upload/${id}/video.mp4`, { method: "PUT", headers: { "x-upload-token": uploadToken(env.cfg, id) }, body: chunks, duplex: "half" } as RequestInit);
    expect(res.status).toBe(413);
  });
});
