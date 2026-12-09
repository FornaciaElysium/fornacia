import { describe, expect, it } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hex } from "viem";
import { loadConfig, type Config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { createJob, INPUT_FAILS_PER_HOUR, pollJob, pollOpenJobs, type Ctx } from "../src/jobs.ts";
import { charge, credit, ensureUser, getBalance, settle } from "../src/ledger.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { MockPods } from "../src/providers/pods.ts";
import { podRow, reconcilePods, startPod, stopPod, tickPods, type PodCtx } from "../src/pods.ts";
import { tierOf } from "../src/tiers.ts";
import { burnBatch, pendingBurn } from "../src/workers/burner.ts";
import { plainDecimal, postPrices } from "../src/workers/oracle.ts";
import { receiptProof, sealHours } from "../src/workers/receipts.ts";

const cfgBase = loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" });
const A = "0x00000000000000000000000000000000000000a1";
const B = "0x00000000000000000000000000000000000000b2";
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7l3j8u0Yz1Qe0mX5p2vYbqK9cZp8f3m1n4o6r7s8t user@laptop";

async function env(over: Partial<Config> = {}) {
  const cfg = { ...cfgBase, FILES_DIR: await mkdtemp(join(tmpdir(), "gw-h-")), ...over };
  const db = await openDb("memory://");
  const provider = new MockProvider();
  const ctx: Ctx = { db, cfg, provider, tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => true };
  const user = await ensureUser(db, A);
  const who = { user, apiKeyId: null as number | null, dailyCapMicro: null as bigint | null };
  return { cfg, db, ctx, provider, user, who };
}

async function podEnv() {
  const e = await env();
  const pods = new MockPods();
  pods.priceTable = new Map<string, number | null>([["NVIDIA GeForce RTX 4090", 0.89]]);
  return { ...e, pods, pctx: { ...e.ctx, pods } as PodCtx };
}

describe("GPU rental hardening", () => {
  it("terminates the machine when its pod was stopped while being created", async () => {
    const { pctx, pods, db, user, who } = await podEnv();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const create = pods.create.bind(pods);
    pods.create = async (spec) => {
      const row = (await podRow(db, spec.name))!;
      await stopPod(pctx, row, "stopped by owner"); // the owner's DELETE lands mid-create
      return create(spec);
    };
    await expect(startPod(pctx, who, { gpu: "rtx4090", sshPublicKey: KEY })).rejects.toThrow(/stopped while it was starting/);
    expect([...pods.pods.values()].every((p) => p.state === "terminated")).toBe(true);
  });

  it("finds and terminates provider pods the database does not hold as open, and nothing else", async () => {
    const { pctx, pods, db, user, who } = await podEnv();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const kept = await startPod(pctx, who, { gpu: "rtx4090", sshPublicKey: KEY });
    // made at the provider, but the row says failed (e.g. create timed out after RunPod made it)
    const orphan = await pods.create({ name: "pod_" + "ab".repeat(12), gpuTypeIds: ["NVIDIA GeForce RTX 4090"], image: "x", diskGb: 20, env: {}, ports: [] });
    // someone else's pod on the same provider account: never touched
    const foreign = await pods.create({ name: "my-own-notebook", gpuTypeIds: ["NVIDIA GeForce RTX 4090"], image: "x", diskGb: 20, env: {}, ports: [] });
    expect(await reconcilePods(pctx)).toBe(1);
    expect(pods.pods.get(orphan.ref)!.state).toBe("terminated");
    expect(pods.pods.get(foreign.ref)!.state).not.toBe("terminated");
    const keptRef = (await podRow(db, kept.id as string))!.provider_ref!;
    expect(pods.pods.get(keptRef)!.state).not.toBe("terminated");
  });

  it("refuses GPU rental to API keys with a daily cap", async () => {
    const { pctx, db, user, who, pods } = await podEnv();
    await credit(db, user.id, "deposit", "d", 10_000_000n);
    await expect(startPod(pctx, { ...who, apiKeyId: 1, dailyCapMicro: 10_000n }, { gpu: "rtx4090", sshPublicKey: KEY })).rejects.toThrow(/daily spend cap/);
    expect(pods.pods.size).toBe(0);
  });

  it("stops a user's pods when their credit covers all of them for too short a time", async () => {
    const { pctx, pods, db, user, who } = await podEnv();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const p1 = await startPod(pctx, who, { gpu: "rtx4090", sshPublicKey: KEY });
    const m2 = await pods.create({ name: "pod_" + "cd".repeat(12), gpuTypeIds: ["NVIDIA GeForce RTX 4090"], image: "x", diskGb: 20, env: {}, ports: [] });
    await db.query(
      `INSERT INTO pods (id, user_id, gpu, class, provider_ref, status, price_micro_hr, billed_until) VALUES ($1,$2,'rtx4090','consumer',$3,'running',1150000, now())`,
      ["pod_" + "cd".repeat(12), user.id, m2.ref],
    );
    // leave $0.05: 2.6 min of one pod (above the 2 min line) but 1.3 min of both
    await db.tx(async (q) => {
      const c = await charge(q, user.id, "spent", 950_000n);
      await settle(q, user.id, "spent", c.burnUnits);
    });
    const r = await tickPods(pctx);
    expect(r.stopped).toBe(2);
    expect((await podRow(db, p1.id as string))!.status).toBe("terminated");
  });
});

describe("job hardening", () => {
  it("fails and refunds a job that was never submitted", async () => {
    const { ctx, db, user } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    await db.tx(async (q) => {
      await charge(q, user.id, "job:0xstuck", 10_000n);
      await q.query(
        `INSERT INTO jobs (id, user_id, model, input, status, cost_micro, paid_with, provider, created_at)
         VALUES ('0xstuck', $1, 'z-image-turbo', '{}', 'queued', 10000, 'credits', 'mock', now() - interval '11 minutes')`,
        [user.id],
      );
    });
    expect((await getBalance(db, user.id)).totalMicro).toBe(990_000n);
    await pollOpenJobs(ctx);
    expect((await pollJob(ctx, "0xstuck"))!).toMatchObject({ status: "failed", error: "not submitted" });
    expect((await getBalance(db, user.id)).totalMicro).toBe(1_000_000n);
  });

  it("keeps polling the other jobs when one of them throws", async () => {
    const { ctx, db, user, who, provider } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    provider.submit = async () => "held";
    let calls = 0;
    provider.status = async () => {
      calls++;
      if (calls === 1) throw new Error("provider hiccup");
      return { state: "done", output: {} };
    };
    const j = await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    await pollOpenJobs(ctx);
    expect((await pollJob(ctx, j.id))!.status).toBe("done");
  });

  it("pauses users whose jobs keep failing on bad input", async () => {
    const { ctx, db, user, who, provider } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    provider.submit = async () => "ref";
    provider.status = async () => ({ state: "failed", error: "input: could not download imageUrl" });
    for (let i = 0; i < INPUT_FAILS_PER_HOUR; i++) {
      const j = await createJob(ctx, who, "trellis-3d", { imageUrl: "https://example.com/a.png" });
      expect(j.status).toBe("failed");
    }
    expect((await getBalance(db, user.id)).totalMicro).toBe(1_000_000n); // all refunded
    await expect(createJob(ctx, who, "trellis-3d", { imageUrl: "https://example.com/a.png" })).rejects.toThrow(/failed on bad input/);
    // other failures do not count
    const other = await ensureUser(db, B);
    await credit(db, other.id, "deposit", "d-other", 1_000_000n);
    provider.status = async () => ({ state: "failed", error: "internal error (RuntimeError)" });
    for (let i = 0; i < INPUT_FAILS_PER_HOUR + 1; i++) await createJob(ctx, { user: other, apiKeyId: null, dailyCapMicro: null }, "z-image-turbo", { prompt: "x" }, false);
  });

  it("shows a receipt only to the job's owner", async () => {
    const { ctx, db, cfg, user, who } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const j = await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    await sealHours(db, cfg, null, Math.floor(Date.now() / 1000) + 3600);
    expect((await receiptProof(db, j.id, user.id))?.sealed).toBe(true);
    const other = await ensureUser(db, B);
    expect(await receiptProof(db, j.id, other.id)).toBeNull();
  });
});

describe("burns", () => {
  function fakeChain() {
    const sent: { units: bigint; batchId: Hex }[] = [];
    const mined = new Map<string, "success" | "reverted">();
    const logs: { batchId: Hex; transactionHash: Hex }[] = [];
    let n = 0;
    let mine = true;
    let room = 2n ** 256n - 1n; // no cap
    const c = {
      operator: {
        chain: undefined,
        account: { address: "0x1" },
        writeContract: async ({ args }: { args: [bigint, Hex] }) => {
          const hash = `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
          sent.push({ units: args[0], batchId: args[1] });
          if (mine) {
            mined.set(hash, "success");
            logs.push({ batchId: args[1], transactionHash: hash });
          }
          return hash;
        },
      },
      pub: {
        getBlockNumber: async () => 100n,
        readContract: async () => room,
        getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
          const s = mined.get(hash);
          if (!s) throw new Error("not found");
          return { status: s };
        },
        waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => {
          const s = mined.get(hash);
          if (!s) throw new Error("timeout");
          return { status: s };
        },
        getLogs: async ({ args }: { args: { batchId: Hex } }) => logs.filter((l) => l.batchId === args.batchId),
      },
    };
    return { c: c as never, sent, mined, logs, setMine: (v: boolean) => (mine = v), setRoom: (v: bigint) => (room = v) };
  }

  it("burns every settled unit once, including rows committed after an earlier batch", async () => {
    const { db, cfg, user } = await env({ CREDITS_ADDRESS: "0x000000000000000000000000000000000000c0de" });
    await credit(db, user.id, "deposit", "tok", 1_000_000n, 1_000n);
    const settleSome = (ref: string, micro: bigint) =>
      db.tx(async (q) => {
        const c = await charge(q, user.id, ref, micro);
        await settle(q, user.id, ref, c.burnUnits);
      });
    await settleSome("a", 10_000n);
    const f = fakeChain();
    expect(await burnBatch(db, cfg, null)).toBe(0n); // no chain: nothing is claimed
    expect((await pendingBurn(db)).units).toBe(10n);
    expect(await burnBatch(db, cfg, f.c)).toBe(10n);
    // a row with a lower id than the last batch's rows but committed later is still burned
    await db.query(`INSERT INTO ledger (id, user_id, kind, ref, delta_micro, burn_units) VALUES (-5, $1, 'settle', 'late', 0, 7)`, [user.id]);
    await settleSome("b", 20_000n);
    expect(await burnBatch(db, cfg, f.c)).toBe(27n);
    expect(await burnBatch(db, cfg, f.c)).toBe(0n);
    expect(f.sent.map((s) => s.units)).toEqual([10n, 27n]);
  });

  it("keeps each batch within the contract's daily burn cap", async () => {
    const { db, cfg, user } = await env({ CREDITS_ADDRESS: "0x000000000000000000000000000000000000c0de" });
    await credit(db, user.id, "deposit", "tok", 1_000_000n, 1_000n);
    for (const [ref, micro] of [["a", 10_000n], ["b", 20_000n], ["c", 30_000n]] as const) {
      await db.tx(async (q) => {
        const c = await charge(q, user.id, ref, micro);
        await settle(q, user.id, ref, c.burnUnits);
      });
    }
    expect((await pendingBurn(db)).units).toBe(60n); // rows of 10, 20 and 30 units
    const f = fakeChain();
    f.setRoom(0n);
    expect(await burnBatch(db, cfg, f.c)).toBe(0n); // cap used up today: nothing claimed
    expect(f.sent).toHaveLength(0);
    f.setRoom(35n);
    expect(await burnBatch(db, cfg, f.c)).toBe(30n); // 10 + 20 fit, 30 more would not
    f.setRoom(100n);
    expect(await burnBatch(db, cfg, f.c)).toBe(30n);
    expect((await pendingBurn(db)).units).toBe(0n);
    expect(f.sent.map((s) => s.units)).toEqual([30n, 30n]);
  });

  it("never burns twice after a crash between sending and recording", async () => {
    const { db, cfg, user } = await env({ CREDITS_ADDRESS: "0x000000000000000000000000000000000000c0de" });
    await credit(db, user.id, "deposit", "tok", 1_000_000n, 1_000n);
    await db.tx(async (q) => {
      const c = await charge(q, user.id, "a", 10_000n);
      await settle(q, user.id, "a", c.burnUnits);
    });
    const f = fakeChain();
    f.setMine(false); // tx sent, still in the mempool when the process dies
    await expect(burnBatch(db, cfg, f.c)).rejects.toThrow();
    expect(f.sent).toHaveLength(1);
    // restart: not mined yet and recent, so nothing is sent again
    expect(await burnBatch(db, cfg, f.c)).toBe(0n);
    expect(f.sent).toHaveLength(1);
    // it lands: the next run records it instead of sending again
    const hash = `0x${"1".padStart(64, "0")}` as Hex;
    f.mined.set(hash, "success");
    f.logs.push({ batchId: f.sent[0]!.batchId, transactionHash: hash });
    expect(await burnBatch(db, cfg, f.c)).toBe(10n);
    expect(f.sent).toHaveLength(1);
    const { rows } = await db.query(`SELECT state, tx_hash FROM burns`);
    expect(rows).toEqual([{ state: "done", tx_hash: hash }]);
  });
});

describe("oracle", () => {
  it("reads tiny prices printed in exponent form", () => {
    expect(plainDecimal(7e-7)).toBe("0.0000007");
    expect(plainDecimal("1.25E-8")).toBe("0.0000000125");
    expect(plainDecimal("3e2")).toBe("300");
    expect(plainDecimal("0.000123")).toBe("0.000123");
    expect(plainDecimal("12.50")).toBe("12.5");
    expect(() => plainDecimal("-1")).toThrow();
  });

  it("still posts HYPE when the token price cannot be read", async () => {
    const cfg = { ...cfgBase, ORACLE_ADDRESS: "0x000000000000000000000000000000000000a11c", TOKEN_ADDRESS: "0x000000000000000000000000000000000000beef" };
    const posted: Hex[][] = [];
    const c = {
      reporter: { writeContract: async ({ args }: { args: [Hex[], bigint[]] }) => (posted.push(args[0]), "0xh") },
      pub: { waitForTransactionReceipt: async () => ({ status: "success" }) },
    } as never;
    const fetchFn = (async (url: string) =>
      String(url).includes("hyperliquid")
        ? new Response(JSON.stringify({ HYPE: "40.5" }))
        : new Response("down", { status: 502 })) as typeof fetch;
    const out = await postPrices(cfg, c, fetchFn);
    expect(Object.keys(out)).toHaveLength(1);
    expect(posted[0]).toHaveLength(1);
  });
});
