import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAbiParameters, keccak256, type Hex } from "viem";
import { buildApp, clientIp } from "../src/app.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { openDb, type Db } from "../src/db.ts";
import type { Ctx } from "../src/jobs.ts";
import { charge, credit, ensureUser, getBalance, grantYield, refundCharge } from "../src/ledger.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { minBalance, tierOf } from "../src/tiers.ts";
import { committedAllocation, earnHoldings, earnTree, splitEarn } from "../src/workers/earn.ts";
import { applyTokenEvents, resetIfStakingChanged, stakedOf } from "../src/workers/tokenIndexer.ts";
import { distributeYield, latestYield } from "../src/workers/yield.ts";
import { capacity, podRow, podView, startPod, stopPod, tickPods, type PodCtx } from "../src/pods.ts";
import { MockPods } from "../src/providers/pods.ts";
import { InsufficientCredits } from "../src/ledger.ts";

const E18 = 10n ** 18n;
const ZERO = "0x0000000000000000000000000000000000000000";
const STAKING = "0x5555555555555555555555555555555555555555";
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const POOL = "0x00000000000000000000000000000000000000ff";
const now = () => Math.floor(Date.now() / 1000);
const cfgBase = loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" });

async function env(over: Partial<Config> = {}) {
  const cfg = { ...cfgBase, FILES_DIR: await mkdtemp(join(tmpdir(), "gw-u-")), ...over };
  const db = await openDb("memory://");
  const ctx: Ctx = { db, cfg, provider: new MockProvider(), tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => true };
  return { cfg, db, ctx };
}

describe("GPU Yield bucket", () => {
  it("is spent first, never counted as paid revenue, and restored on refund", async () => {
    const { db } = await env();
    const u = await ensureUser(db, A);
    await credit(db, u.id, "deposit", "d:0", 5_000_000n);
    expect(await db.tx((q) => grantYield(q, u.id, 100, 1_000_000n, 7_000_000n))).toBe(true);
    expect(await db.tx((q) => grantYield(q, u.id, 100, 1_000_000n, 7_000_000n))).toBe(false); // once per day

    const c = await db.tx((q) => charge(q, u.id, "job:y", 1_500_000n));
    expect(c.yieldMicro).toBe(1_000_000n);
    let b = await getBalance(db, u.id);
    expect(b.yieldMicro).toBe(0n);
    expect(b.stableMicro).toBe(4_500_000n);

    await db.tx((q) => refundCharge(q, u.id, "job:y", 1_500_000n, c));
    b = await getBalance(db, u.id);
    expect(b.yieldMicro).toBe(1_000_000n);
    expect(b.stableMicro).toBe(5_000_000n);
  });

  it("piles up only to the cap", async () => {
    const { db } = await env();
    const u = await ensureUser(db, A);
    for (let d = 1; d <= 10; d++) await db.tx((q) => grantYield(q, u.id, d, 1_000n, 3_000n));
    expect((await getBalance(db, u.id)).yieldMicro).toBe(3_000n);
  });
});

describe("staking in holdings", () => {
  it("a stake is not a sale: no dip in the 24h lowest holding, and it counts for the tier", async () => {
    const { db } = await env();
    const t0 = now() - 3 * 86400;
    await applyTokenEvents(db, [{ kind: "transfer", from: ZERO, to: A, value: 1000n * E18, ts: t0 }], undefined, STAKING);
    // stake 600 an hour ago: transfer out and the Staked event land at the same block time
    const t1 = now() - 3600;
    await applyTokenEvents(
      db,
      [
        { kind: "transfer", from: A, to: STAKING, value: 600n * E18, ts: t1 },
        { kind: "stake", account: A, newStake: 600n * E18, ts: t1 },
      ],
      undefined,
      STAKING,
    );
    expect(await minBalance(db, A, 86400)).toBe(1000n);
    expect(await stakedOf(db, A)).toBe(600n * E18);
    // the staking contract is not a holder itself
    expect((await db.query(`SELECT 1 FROM token_balances WHERE wallet = $1`, [STAKING])).rows.length).toBe(0);

    // asking to unstake drops the holding at once (unbonding tokens do not count)
    await applyTokenEvents(db, [{ kind: "stake", account: A, newStake: 100n * E18, ts: now() - 60 }], undefined, STAKING);
    expect(await minBalance(db, A, 86400)).toBe(500n);
  });

  it("re-indexes from scratch when the staking address appears after indexing began", async () => {
    const { db, cfg } = await env();
    expect(await resetIfStakingChanged(db, cfg)).toBe(false); // first run, nothing indexed: just remembers ""
    await applyTokenEvents(db, [{ kind: "transfer", from: ZERO, to: A, value: E18, ts: now() }], 123n);
    expect(await resetIfStakingChanged(db, cfg)).toBe(false); // unchanged
    expect(await resetIfStakingChanged(db, { ...cfg, STAKING_ADDRESS: STAKING })).toBe(true);
    expect((await db.query(`SELECT 1 FROM token_balances`)).rows.length).toBe(0);
    expect((await db.query(`SELECT 1 FROM kv WHERE k = 'token.block'`)).rows.length).toBe(0);
  });
});

describe("GPU Yield distribution", () => {
  it("shares a revenue-funded budget by stake, once per day", async () => {
    const { db, cfg } = await env({ YIELD_REVENUE_BPS: 1000, YIELD_MIN_DAILY_USD: 0, YIELD_MAX_DAILY_USD: 200 });
    const day = Math.floor(Date.now() / 86_400_000);
    const payer = await ensureUser(db, "0x00000000000000000000000000000000000000c3");
    // yesterday: $30 of paid jobs ($10 of it paid with token credits, which is not revenue), one failed job
    const y = new Date((day - 1) * 86_400_000 + 3600_000).toISOString();
    for (const [id, cost, tok, status] of [
      ["0x01", 20_000_000, 0, "done"],
      ["0x02", 10_000_000, 10_000_000, "done"],
      ["0x03", 50_000_000, 0, "failed"],
    ] as const) {
      await db.query(
        `INSERT INTO jobs (id, user_id, model, input, status, cost_micro, paid_with, token_micro, provider, finished_at)
         VALUES ($1,$2,'m','{}',$3,$4,'credits',$5,'mock',$6)`,
        [id, payer.id, status, cost, tok, y],
      );
    }
    await applyTokenEvents(db, [
      { kind: "stake", account: A, newStake: 300n * E18, ts: now() - 100 },
      { kind: "stake", account: B, newStake: 100n * E18, ts: now() - 100 },
    ]);

    const r = await distributeYield(db, cfg, day);
    expect(r!.revenueMicro).toBe(20_000_000n);
    expect(r!.budgetMicro).toBe(2_000_000n); // 10%
    expect((await getBalance(db, (await ensureUser(db, A)).id)).yieldMicro).toBe(1_500_000n);
    expect((await getBalance(db, (await ensureUser(db, B)).id)).yieldMicro).toBe(500_000n);
    expect(await distributeYield(db, cfg, day)).toBeNull();
    expect((await latestYield(db))!.microPerMillionTokens).toBe(5_000_000_000n); // $2 over 400 tokens => $5000 per million
  });

  it("respects the floor and the ceiling", async () => {
    const { db, cfg } = await env({ YIELD_MIN_DAILY_USD: 1, YIELD_MAX_DAILY_USD: 2 });
    await applyTokenEvents(db, [{ kind: "stake", account: A, newStake: 5n * E18, ts: now() }]);
    expect((await distributeYield(db, cfg, 10))!.budgetMicro).toBe(1_000_000n);
  });
});

describe("Earn distribution", () => {
  it("weights by 24h-lowest holding incl. stake, excludes pools and dust", async () => {
    const { db } = await env();
    const old = now() - 2 * 86400;
    await applyTokenEvents(db, [
      { kind: "transfer", from: ZERO, to: A, value: 3000n * E18, ts: old },
      { kind: "transfer", from: ZERO, to: B, value: 1000n * E18, ts: old },
      { kind: "transfer", from: ZERO, to: POOL, value: 900_000n * E18, ts: old },
      { kind: "transfer", from: ZERO, to: "0x00000000000000000000000000000000000000d4", value: 5n * E18, ts: old },
      // B bought 5000 more an hour ago: only the lowest holding of the day counts
      { kind: "transfer", from: POOL, to: B, value: 5000n * E18, ts: now() - 3600 },
    ]);
    const h = await earnHoldings(db, 86400, now(), new Set([POOL]), 10n * E18);
    expect([...h.entries()].sort()).toEqual([
      [A, 3000n * E18],
      [B, 1000n * E18],
    ]);
    const { alloc, added } = splitEarn(new Map([[A, 7n]]), h, 4n * E18);
    expect(alloc.get(A)).toBe(3n * E18 + 7n);
    expect(alloc.get(B)).toBe(1n * E18);
    expect(added).toBe(4n * E18);
  });

  it("builds leaves the contract verifies, and resumes from the committed root only", async () => {
    const { db } = await env();
    const alloc = new Map([
      [A, 5n],
      [B, 9n],
    ]);
    const tree = earnTree(alloc);
    // leaf = keccak256(keccak256(abi.encode(account, cumulative))), as HolderEarn.claim builds it
    const inner = keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [A as Hex, 5n]));
    expect(tree.leafHash([A, "5"])).toBe(keccak256(inner));

    await db.query(`INSERT INTO earn_epochs (epoch, root, allocated, added, holders, tree, tx) VALUES (1,$1,14,14,2,$2,'0x1')`, [tree.root, JSON.stringify(tree.dump())]);
    const bigger = earnTree(new Map([[A, 50n]]));
    await db.query(`INSERT INTO earn_epochs (epoch, root, allocated, added, holders, tree) VALUES (2,$1,50,36,1,$2)`, [bigger.root, JSON.stringify(bigger.dump())]);

    // the chain only accepted epoch 1: epoch 2 is dropped, totals come from epoch 1
    const base = await committedAllocation(db, tree.root);
    expect(base.epoch).toBe(1);
    expect(base.alloc.get(A)).toBe(5n);
    expect((await db.query(`SELECT epoch FROM earn_epochs`)).rows.map((r) => Number(r.epoch))).toEqual([1]);
    await expect(committedAllocation(db, "0x" + "ab".repeat(32))).rejects.toThrow(/not in the database/);
  });
});

describe("public API limits and utility routes", () => {
  it("limits each client address per minute, but never worker uploads", async () => {
    const { ctx } = await env({ IP_RATE_PER_MIN: 3 });
    const app = buildApp(ctx, async () => true);
    const get = (ip: string) => app.request("/v1/models", { headers: { "x-real-ip": ip } });
    for (let i = 0; i < 3; i++) expect((await get("1.1.1.1")).status).toBe(200);
    expect((await get("1.1.1.1")).status).toBe(429);
    expect((await get("2.2.2.2")).status).toBe(200);
    for (let i = 0; i < 5; i++) {
      const r = await app.request("/v1/upload/0xabc/x.png", { method: "PUT", headers: { "x-real-ip": "1.1.1.1" }, body: "x" });
      expect(r.status).not.toBe(429);
    }
  });

  it("reads the client address the proxy reports", () => {
    // the proxy appends the address it saw to X-Forwarded-For; a client's own X-Real-IP or earlier
    // X-Forwarded-For entries cannot pick the rate-limit bucket
    expect(clientIp((n) => ({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.2.3.4" })[n])).toBe("1.2.3.4");
    expect(clientIp((n) => ({ "x-forwarded-for": "6.6.6.6, 7.7.7.7" })[n])).toBe("7.7.7.7");
    expect(clientIp((n) => ({ "x-real-ip": "9.9.9.9" })[n])).toBe("9.9.9.9");
    expect(clientIp((n) => ({ "x-forwarded-for": "8.8.8.8, " + "a".repeat(5000) })[n])).toHaveLength(64);
    expect(clientIp(() => undefined)).toBe("local");
  });

  it("serves yield info and says when Earn is not live", async () => {
    const { ctx, db, cfg } = await env({ YIELD_MIN_DAILY_USD: 1 });
    const app = buildApp(ctx, async () => true);
    await applyTokenEvents(db, [{ kind: "stake", account: A, newStake: 2_000_000n * E18, ts: now() }]);
    await distributeYield(db, cfg, 20_000);
    const y = await (await app.request("/v1/yield")).json();
    expect(y.latest).toMatchObject({ day: "2024-10-04", budgetUsd: "1.000000", stakers: 1, usdPerMillionTokensPerDay: "0.500000" });
    expect((await app.request(`/v1/earn/${A}`)).status).toBe(404);
    expect((await app.request(`/v1/earn/nope`)).status).toBe(400);
  });
});

describe("GPU rental", () => {
  const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7l3j8u0Yz1Qe0mX5p2vYbqK9cZp8f3m1n4o6r7s8t user@laptop";
  async function podEnv(over: Partial<Config> = {}) {
    const e = await env(over);
    const pods = new MockPods();
    pods.priceTable = new Map<string, number | null>([
      ["NVIDIA GeForce RTX 4090", 0.89],
      ["NVIDIA H100 80GB HBM3", 4.39],
      ["NVIDIA GeForce RTX 5090", 1.7], // too close to our $1.79: margin guard
    ]);
    const ctx = { ...e.ctx, pods } as PodCtx;
    const user = await ensureUser(e.db, A);
    const who = { user, apiKeyId: null, dailyCapMicro: null };
    return { ...e, ctx, pods, user, who };
  }

  it("checks key, tier, credit and price before creating anything", async () => {
    const { ctx, who, user, db, pods } = await podEnv();
    await expect(startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: "not a key" })).rejects.toThrow(/sshPublicKey/);
    await expect(startPod(ctx, who, { gpu: "h100", sshPublicKey: KEY })).rejects.toThrow(/higher holder tier/);
    await expect(startPod(ctx, who, { gpu: "rtx5090", sshPublicKey: KEY })).rejects.toThrow(/not available/);
    await expect(startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: KEY })).rejects.toBeInstanceOf(InsufficientCredits);
    expect(pods.pods.size).toBe(0);

    await credit(db, user.id, "deposit", "d:1", 1_000_000n); // $1 = 52 min of a $1.15/h 4090
    const p = await startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: KEY });
    expect(p).toMatchObject({ gpu: "rtx4090", status: "starting", priceUsdHr: "1.15" });
    const made = [...pods.pods.values()][0]!;
    expect(made.spec.env.PUBLIC_KEY).toBe(KEY);
    expect(made.spec.env.JUPYTER_PASSWORD).toHaveLength(16);
    // one at a time on the public tier
    await expect(startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: KEY })).rejects.toThrow(/at most 1 pods/);
  });

  it("bills by the second, never below zero, and stops the pod before credit runs out", async () => {
    const { ctx, who, user, db, pods } = await podEnv();
    await credit(db, user.id, "deposit", "d:1", 300_000n); // $0.30
    const p = await startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: KEY });
    const ref = [...pods.pods.keys()][0]!;
    pods.setRunning(ref);
    // pretend the pod has run 10 minutes unbilled
    await db.query(`UPDATE pods SET billed_until = now() - interval '600 seconds' WHERE id = $1`, [p.id as string]);
    await tickPods(ctx);
    let row = (await podRow(db, p.id as string))!;
    expect(row.status).toBe("running");
    expect(Number(row.billed_micro)).toBeGreaterThanOrEqual(191_000); // 600 s x $1.15/h = $0.1917
    expect(Number(row.billed_micro)).toBeLessThanOrEqual(192_000);
    const v = await podView(ctx, row);
    expect(v.ssh).toBe("ssh root@203.0.113.7 -p 40022");
    expect(v.jupyter!.url).toContain("8888");

    // another 10 minutes: only ~$0.108 left, so it takes what is there and stops the pod
    await db.query(`UPDATE pods SET billed_until = now() - interval '600 seconds' WHERE id = $1`, [p.id as string]);
    const r = await tickPods(ctx);
    expect(r.stopped).toBe(1);
    row = (await podRow(db, p.id as string))!;
    expect(row.status).toBe("terminated");
    expect(row.end_reason).toBe("credits ran out");
    expect((await getBalance(db, user.id)).totalMicro).toBe(0n);
    expect(pods.pods.get(ref)!.state).toBe("terminated");
  });

  it("stops billing when the pod ends at the provider, and the owner can stop it", async () => {
    const { ctx, who, user, db, pods } = await podEnv();
    await credit(db, user.id, "deposit", "d:1", 5_000_000n);
    const p1 = await startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: KEY });
    pods.pods.get([...pods.pods.keys()][0]!)!.state = "exited";
    await tickPods(ctx);
    expect((await podRow(db, p1.id as string))!.status).toBe("terminated");

    const p2 = await startPod(ctx, who, { gpu: "rtx4090", sshPublicKey: KEY });
    await stopPod(ctx, (await podRow(db, p2.id as string))!, "stopped by owner");
    expect((await podRow(db, p2.id as string))!).toMatchObject({ status: "terminated", end_reason: "stopped by owner" });
  });

  it("reports hours left per GPU from the class budget", async () => {
    const { ctx } = await podEnv({ POD_BUDGETS_USD: '{"consumer":8.9,"pro":0,"datacenter":25,"top":0}' });
    const cap = await capacity(ctx);
    const g4090 = cap.find((g) => g.id === "rtx4090")!;
    expect(g4090).toMatchObject({ available: true, hoursLeft: 10, priceUsdHr: "1.15" });
    expect(cap.find((g) => g.id === "rtx5090")!.available).toBe(false); // margin guard
    expect(cap.find((g) => g.id === "a6000")!.available).toBe(false); // no price / no budget
  });
});
