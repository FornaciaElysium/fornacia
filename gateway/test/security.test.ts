import { describe, expect, it } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyMessage } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { buildApp } from "../src/app.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { createJob, JobError, pollJob, priceFor, type Ctx } from "../src/jobs.ts";
import { credit, ensureUser, getBalance } from "../src/ledger.ts";
import { modelById, type ModelSpec } from "../src/models.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { tierOf } from "../src/tiers.ts";
import { isPublicHttpsUrl } from "../src/urls.ts";
import { buildHourTree, sealHours } from "../src/workers/receipts.ts";

const cfgBase = loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" });
const A = "0x00000000000000000000000000000000000000a1";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]).toString("base64");

async function env(over: Partial<Config> = {}) {
  const cfg = { ...cfgBase, FILES_DIR: await mkdtemp(join(tmpdir(), "gw-s-")), PUBLIC_ORIGIN: "https://gw.test", ...over };
  const db = await openDb("memory://");
  const provider = new MockProvider();
  const ctx: Ctx = { db, cfg, provider, tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => true };
  const user = await ensureUser(db, A);
  const who = { user, apiKeyId: null as number | null, dailyCapMicro: null as bigint | null };
  const app = buildApp(ctx, ({ address, message, signature }) => verifyMessage({ address, message, signature }));
  const call = async (method: string, path: string, body?: string, token?: string) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { cfg, db, ctx, provider, user, who, app, call };
}

async function login(e: Awaited<ReturnType<typeof env>>) {
  const account = privateKeyToAccount(generatePrivateKey());
  const { body: n } = await e.call("POST", "/v1/auth/nonce");
  const message = createSiweMessage({ address: account.address, chainId: 99901, domain: "app.test", nonce: n.nonce, uri: "https://app.test", version: "1" });
  const res = await e.call("POST", "/v1/auth/verify", JSON.stringify({ message, signature: await account.signMessage({ message }) }));
  expect(res.status).toBe(200);
  return res.body.token as string;
}

describe("URLs handed to GPU workers", () => {
  it("accepts public https URLs only", () => {
    for (const ok of ["https://example.com/a.png", "https://cdn.example.org:8443/x/y.wav?sig=1", "https://8.8.8.8/a.png"]) {
      expect(isPublicHttpsUrl(ok), ok).toBe(true);
    }
    for (const bad of [
      "http://example.com/a.png",
      "https://localhost/a.png",
      "https://api.localhost/a.png",
      "https://metadata/computeMetadata",
      "https://printer.local/a.png",
      "https://127.0.0.1/a.png",
      "https://2130706433/a.png", // 127.0.0.1 as one number
      "https://0x7f.1/a.png",
      "https://10.1.2.3/a.png",
      "https://172.20.0.5/a.png",
      "https://192.168.1.1/a.png",
      "https://169.254.169.254/latest/meta-data",
      "https://100.64.0.1/a.png",
      "https://0.0.0.0/a.png",
      "https://[::1]/a.png",
      "https://[::ffff:127.0.0.1]/a.png",
      "https://[fd00::1]/a.png",
      "https://user:secret@example.com/a.png",
      "https://example.com/" + "a".repeat(3000),
      "not a url",
    ]) {
      expect(isPublicHttpsUrl(bad), bad).toBe(false);
    }
  });

  it("refuses private image and voice URLs before any charge", async () => {
    const { ctx, db, user, who, call } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const q = await call("POST", "/v1/quote", JSON.stringify({ model: "trellis-3d", input: { imageUrl: "https://169.254.169.254/latest" } }));
    expect(q.status).toBe(400);
    expect(q.body.error).toMatch(/public https URL/);
    await expect(createJob(ctx, who, "chatterbox-tts", { text: "hi", voiceUrl: "https://127.0.0.1:8787/v1/me" })).rejects.toThrow(/public https URL/);
    expect((await getBalance(db, user.id)).totalMicro).toBe(1_000_000n);
    expect((await call("POST", "/v1/quote", JSON.stringify({ model: "trellis-3d", input: { imageUrl: "https://example.com/a.png" } }))).status).toBe(200);
  });
});

describe("prices", () => {
  it("never lets a model run for a zero, negative or missing price", () => {
    const spec = modelById.get("z-image-turbo")!;
    const broken = (p: unknown) => ({ ...spec, priceMicro: () => p }) as unknown as ModelSpec;
    for (const p of [0n, -1n, undefined, Number.NaN, 10_000]) expect(() => priceFor(broken(p), {})).toThrow(JobError);
    expect(priceFor(spec, { prompt: "x" })).toBeGreaterThan(0n);
  });
});

describe("job lifecycle", () => {
  it("keeps the provider's error text out of a failed submit and refunds it", async () => {
    const { ctx, db, user, who, provider } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    provider.submit = async () => {
      throw new Error("runpod submit 500: endpoint abc123secret internal trace");
    };
    const j = await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    expect(j.status).toBe("failed");
    expect(j.error).toBe("submit failed: the GPU provider did not accept the job");
    expect((await getBalance(db, user.id)).totalMicro).toBe(1_000_000n);
  });

  it("does not revive a job that failed (and was refunded) while it was being submitted", async () => {
    const { ctx, db, user, who, provider } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const cancelled: string[] = [];
    provider.submit = async (_m, _i, meta) => {
      // the job is failed by the background loop while the provider call is still out
      await db.query(`UPDATE jobs SET created_at = now() - interval '11 minutes' WHERE id = $1`, [meta!.jobId]);
      await pollJob(ctx, meta!.jobId);
      return "late-ref";
    };
    provider.cancel = async (ref) => void cancelled.push(ref);
    provider.status = async () => ({ state: "done", output: { ok: true } });
    const j = await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    expect(j.status).toBe("failed");
    expect(cancelled).toEqual(["late-ref"]);
    expect((await pollJob(ctx, j.id))!.status).toBe("failed");
    expect((await getBalance(db, user.id)).totalMicro).toBe(1_000_000n); // refunded once, never charged again
  });

  it("stores worker outputs under a valid file name whatever the field is called", async () => {
    const { ctx, db, user, who, provider } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    provider.nextOutput = { "-Weird Name!_base64": PNG, [`${"x".repeat(80)}_base64`]: PNG };
    const j = await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    expect(j.status).toBe("done");
    expect(j.files.map((f) => f.name).sort()).toEqual(["weirdname.png", `${"x".repeat(50)}.png`]);
  });

  it("fails and refunds a finished job whose output cannot be stored, once the run timeout has passed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gw-s-"));
    const notADir = join(dir, "file");
    await writeFile(notADir, "x");
    const { ctx, db, user, provider } = await env({ FILES_DIR: notADir });
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    provider.status = async () => ({ state: "done", output: { image_base64: PNG } });
    const insert = async (id: string, age: string) => {
      await db.query(
        `INSERT INTO jobs (id, user_id, model, input, status, cost_micro, paid_with, provider, provider_ref, created_at)
         VALUES ($1, $2, 'z-image-turbo', '{}', 'running', 0, 'credits', 'mock', 'ref', now() - $3::interval)`,
        [id, user.id, age],
      );
    };
    const fresh = "0x" + "1".repeat(64);
    const old = "0x" + "2".repeat(64);
    await insert(fresh, "1 minute");
    await insert(old, "31 minutes");
    await expect(pollJob(ctx, fresh)).rejects.toThrow(); // retried on the next poll
    expect((await db.query(`SELECT status FROM jobs WHERE id = $1`, [fresh])).rows[0]!.status).toBe("running");
    expect(await pollJob(ctx, old)).toMatchObject({ status: "failed", error: "could not store the output" });
  });
});

describe("request bodies", () => {
  it("answers malformed sign-in and key requests with 4xx, never 500", async () => {
    const e = await env();
    for (const body of ["null", "[]", '"x"', JSON.stringify({ message: { a: 1 }, signature: "0x00" }), JSON.stringify({ message: "x", signature: "nothex" })]) {
      const r = await e.call("POST", "/v1/auth/verify", body);
      expect(r.status, body).toBe(401);
    }
    const token = await login(e);
    expect((await e.call("POST", "/v1/keys", "null", token)).status).toBe(201);
    expect((await e.call("DELETE", "/v1/keys/abc", undefined, token)).status).toBe(400);
    expect((await e.call("DELETE", "/v1/keys/1", undefined, token)).status).toBe(204);
  });
});

describe("receipt sealing", () => {
  function chain(onchainRoot: () => string) {
    const sent: bigint[] = [];
    const c = {
      operator: {
        writeContract: async ({ args }: { args: [bigint] }) => {
          sent.push(args[0]);
          return "0x" + "ab".repeat(32);
        },
      },
      pub: {
        readContract: async () => [onchainRoot(), 1, 1n],
        waitForTransactionReceipt: async () => ({ status: "success" }),
        getBlockNumber: async () => 50_000n,
        getLogs: async () => [{ transactionHash: "0x" + "cd".repeat(32) }],
      },
    };
    return { c: c as never, sent };
  }

  it("adopts an hour an earlier run already sealed instead of retrying it forever", async () => {
    const { ctx, db, cfg, who, user } = await env({ RECEIPTS_ADDRESS: "0x000000000000000000000000000000000000beef" });
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    const j = await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    const hour = Math.floor(Date.now() / 3_600_000);
    const tree = (await buildHourTree(db, hour))!;
    const { c, sent } = chain(() => tree.root);
    await db.query(`INSERT INTO kv (k, v) VALUES ('receipts.hour', $1)`, [String(hour - 1)]);
    expect(await sealHours(db, cfg, c, (hour + 1) * 3600 + 5)).toEqual([hour]);
    expect(sent).toHaveLength(0); // nothing sent: it would revert AlreadySealed
    const { rows } = await db.query(`SELECT root, tx_hash FROM receipts WHERE hour = $1`, [hour]);
    expect(rows[0]).toEqual({ root: tree.root, tx_hash: "0x" + "cd".repeat(32) });
    expect(j.status).toBe("done");
  });

  it("skips an hour sealed onchain with another root, and sends new seals", async () => {
    const { ctx, db, cfg, who, user } = await env({ RECEIPTS_ADDRESS: "0x000000000000000000000000000000000000beef" });
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    const hour = Math.floor(Date.now() / 3_600_000);
    await db.query(`INSERT INTO kv (k, v) VALUES ('receipts.hour', $1)`, [String(hour - 1)]);
    const other = chain(() => "0x" + "99".repeat(32));
    expect(await sealHours(db, cfg, other.c, (hour + 1) * 3600 + 5)).toEqual([]);
    expect((await db.query(`SELECT v FROM kv WHERE k = 'receipts.hour'`)).rows[0]!.v).toBe(String(hour));

    await db.query(`UPDATE kv SET v = $1 WHERE k = 'receipts.hour'`, [String(hour - 1)]);
    const fresh = chain(() => "0x" + "0".repeat(64));
    expect(await sealHours(db, cfg, fresh.c, (hour + 1) * 3600 + 5)).toEqual([hour]);
    expect(fresh.sent).toEqual([BigInt(hour)]);
  });

  it("puts hours stored before the contract was configured onchain once it is", async () => {
    const { ctx, db, cfg, who, user } = await env();
    await credit(db, user.id, "deposit", "d", 1_000_000n);
    await createJob(ctx, who, "z-image-turbo", { prompt: "x" }, false);
    const hour = Math.floor(Date.now() / 3_600_000);
    await db.query(`INSERT INTO kv (k, v) VALUES ('receipts.hour', $1)`, [String(hour - 1)]);
    // no contract yet: the hour is stored offchain and the cursor moves on
    expect(await sealHours(db, cfg, null, (hour + 1) * 3600 + 5)).toEqual([hour]);
    const stored = (await db.query(`SELECT root, count, tx_hash FROM receipts WHERE hour = $1`, [hour])).rows[0]!;
    expect(stored.tx_hash).toBeNull();

    // the contract is configured: the next run seals the stored root, once
    const live = { ...cfg, RECEIPTS_ADDRESS: "0x000000000000000000000000000000000000beef" };
    const sentArgs: unknown[][] = [];
    const fresh = chain(() => "0x" + "0".repeat(64));
    const c = fresh.c as unknown as { operator: { writeContract: (a: { args: unknown[] }) => Promise<string> } };
    const write = c.operator.writeContract;
    c.operator.writeContract = async (a) => (sentArgs.push(a.args), write(a));
    expect(await sealHours(db, live, fresh.c, (hour + 2) * 3600 + 5)).toEqual([]);
    expect(sentArgs).toEqual([[BigInt(hour), stored.root, Number(stored.count)]]);
    expect((await db.query(`SELECT tx_hash FROM receipts WHERE hour = $1`, [hour])).rows[0]!.tx_hash).toBe("0x" + "ab".repeat(32));
    expect(await sealHours(db, live, fresh.c, (hour + 2) * 3600 + 5)).toEqual([]);
    expect(sentArgs).toHaveLength(1);

    // an hour some other run already sealed with our root is adopted, not sent again
    await db.query(`UPDATE receipts SET tx_hash = NULL WHERE hour = $1`, [hour]);
    const adopted = chain(() => String(stored.root));
    await sealHours(db, live, adopted.c, (hour + 2) * 3600 + 5);
    expect(adopted.sent).toHaveLength(0);
    expect((await db.query(`SELECT tx_hash FROM receipts WHERE hour = $1`, [hour])).rows[0]!.tx_hash).toBe("0x" + "cd".repeat(32));
  });
});

