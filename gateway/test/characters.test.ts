import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyMessage, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { buildApp } from "../src/app.ts";
import { datasetDir, tidyCharacters, withTrigger } from "../src/characters.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { saveFile } from "../src/files.ts";
import { expireOutputs, type Ctx } from "../src/jobs.ts";
import { credit, ensureUser, getBalance } from "../src/ledger.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { tierOf } from "../src/tiers.ts";

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 3)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
const LORA = Buffer.concat([Buffer.from([8, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('{"a":1}'), Buffer.alloc(64, 1)]);

async function setup(over: Partial<Config> = {}) {
  const cfg = {
    ...loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" }),
    FILES_DIR: await mkdtemp(join(tmpdir(), "gw-chars-")),
    PUBLIC_ORIGIN: "https://gw.test",
    ...over,
  };
  const db = await openDb("memory://");
  const provider = new MockProvider();
  // a training worker uploads its LoRA and preview before it reports done
  provider.onSubmit = async (model, _input, meta) => {
    if (model === "character-train" && meta) {
      await saveFile(cfg, meta.jobId, "lora.safetensors", LORA);
      await saveFile(cfg, meta.jobId, "preview.jpg", JPG);
    }
  };
  const ctx: Ctx = { db, cfg, provider, tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => true };
  const app = buildApp(ctx, ({ address, message, signature }) => verifyMessage({ address, message, signature }));
  const call = async (method: string, path: string, body?: unknown, token?: string, raw?: BodyInit) => {
    const res = await app.request(path, {
      method,
      headers: { ...(raw ? {} : { "content-type": "application/json" }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed as any, headers: res.headers };
  };
  return { cfg, db, provider, ctx, app, call };
}
type Env = Awaited<ReturnType<typeof setup>>;

async function login(env: Env, key: Hex = generatePrivateKey()) {
  const account = privateKeyToAccount(key);
  const { body: n } = await env.call("POST", "/v1/auth/nonce");
  const message = createSiweMessage({ address: account.address, chainId: 99901, domain: "app.test", nonce: n.nonce, uri: "https://app.test", version: "1", statement: n.statement });
  const res = await env.call("POST", "/v1/auth/verify", { message, signature: await account.signMessage({ message }) });
  expect(res.status).toBe(200);
  const id = (await ensureUser(env.db, account.address.toLowerCase())).id;
  await credit(env.db, id, "deposit", `d:${id}`, 50_000_000n);
  return { token: res.body.token as string, id };
}

const form = (...files: Buffer[]) => {
  const f = new FormData();
  for (const b of files) f.append("images", new Blob([new Uint8Array(b)]), "x.jpg");
  return f;
};

async function draft(env: Env, s: { token: string }, n = 5, kind = "subject") {
  const c = await env.call("POST", "/v1/characters", { name: "Copper bot", kind, classWord: kind === "subject" ? "Copper  Robot " : undefined, consent: true }, s.token);
  expect(c.status).toBe(201);
  if (n > 0) {
    const up = await env.call("POST", `/v1/characters/${c.body.id}/images`, undefined, s.token, form(...Array.from({ length: n }, (_, i) => (i % 2 ? PNG : JPG))));
    expect(up.status).toBe(201);
  }
  return c.body.id as string;
}

describe("characters: drafts and pictures", () => {
  it("needs a wallet session and consent, and checks the name and kind", async () => {
    const env = await setup();
    const s = await login(env);
    expect((await env.call("POST", "/v1/characters", { name: "x", consent: true })).status).toBe(401);
    expect((await env.call("POST", "/v1/characters", { name: "x" }, s.token)).status).toBe(400);
    expect((await env.call("POST", "/v1/characters", { name: "  ", consent: true }, s.token)).status).toBe(400);
    expect((await env.call("POST", "/v1/characters", { name: "x".repeat(41), consent: true }, s.token)).status).toBe(400);
    expect((await env.call("POST", "/v1/characters", { name: "x", kind: "person", consent: true }, s.token)).status).toBe(400);
    // a subject says what it is, in plain letters; a style needs nothing
    expect((await env.call("POST", "/v1/characters", { name: "x", consent: true }, s.token)).status).toBe(400);
    for (const bad of ["a", "robot!", "x".repeat(31), "1man", "woman,"]) {
      expect((await env.call("POST", "/v1/characters", { name: "x", classWord: bad, consent: true }, s.token)).status).toBe(400);
    }
    const subj = await env.call("POST", "/v1/characters", { name: "Me", classWord: "Young  Woman", consent: true }, s.token);
    expect(subj.status).toBe(201);
    expect(subj.body).toMatchObject({ kind: "subject", classWord: "young woman" });
    await env.call("DELETE", `/v1/characters/${subj.body.id}`, undefined, s.token);
    const c = await env.call("POST", "/v1/characters", { name: "Neon ink", kind: "style", consent: true }, s.token);
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ name: "Neon ink", kind: "style", classWord: null, status: "draft", imageCount: 0, images: [] });
    expect(c.body.id).toMatch(/^ch_[0-9a-f]{24}$/);
    expect(c.body.trigger).toMatch(/^[a-z]{6}[0-9]{2}$/);

    const key = await env.call("POST", "/v1/keys", { label: "bot" }, s.token);
    expect((await env.call("POST", "/v1/characters", { name: "x", consent: true }, key.body.key)).status).toBe(403);
    expect((await env.call("GET", "/v1/characters", undefined, key.body.key)).body.characters).toHaveLength(1); // reading is fine
  });

  it("takes pictures in batches, only real images, at most 30, and serves them through signed links", async () => {
    const env = await setup();
    const s = await login(env);
    const other = await login(env);
    const id = await draft(env, s, 0);

    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(Buffer.from("not an image at all")))).status).toBe(400);
    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(...Array(11).fill(JPG)))).status).toBe(400); // 10 per batch
    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, other.token, form(JPG))).status).toBe(404);
    for (let i = 0; i < 3; i++) expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(...Array(10).fill(JPG)))).status).toBe(201);
    const full = await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(PNG));
    expect(full.status).toBe(400);
    expect(full.body.error).toMatch(/at most 30/);

    const c = await env.call("GET", `/v1/characters/${id}`, undefined, s.token);
    expect(c.body.imageCount).toBe(30);
    const first = c.body.images[0];
    expect(first.name).toBe("00.jpg");
    const path = first.url.replace("https://gw.test", "");
    const got = await env.app.request(path);
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer())).toEqual(JPG);
    expect((await env.app.request(path.replace(/sig=[^&]+/, "sig=bad"))).status).toBe(403);
    expect((await env.app.request(path.replace("00.jpg", "01.jpg"))).status).toBe(403); // the signature covers the name

    const del = await env.call("DELETE", `/v1/characters/${id}/images/00.jpg`, undefined, s.token);
    expect(del.body.imageCount).toBe(29);
    expect((await env.call("DELETE", `/v1/characters/${id}/images/..%2Fx`, undefined, s.token)).status).toBe(404);
    expect((await env.call("GET", `/v1/characters/${id}`, undefined, other.token)).status).toBe(404);
  });
});

describe("characters: training", () => {
  it("trains once for its price, then drops the pictures, and the LoRA is kept past retention", async () => {
    const env = await setup();
    const s = await login(env);
    const id = await draft(env, s, 4);
    expect((await env.call("POST", `/v1/characters/${id}/train`, {}, s.token)).status).toBe(400); // 4 < 5
    await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(JPG));

    const before = (await getBalance(env.db, s.id)).totalMicro;
    const t = await env.call("POST", `/v1/characters/${id}/train`, {}, s.token);
    expect(t.status).toBe(202);
    expect(t.body.status).toBe("ready");
    expect(t.body.previewUrl).toMatch(/^https:\/\/gw\.test\/v1\/files\/0x[0-9a-f]{64}\/preview\.jpg\?exp=/);
    expect((await getBalance(env.db, s.id)).totalMicro).toBe(before - 2_000_000n);

    const sent = env.provider.submitted.at(-1)!;
    expect(sent.model).toBe("character-train");
    expect(sent.input).toMatchObject({ trigger: t.body.trigger, kind: "subject", classWord: "copper robot", steps: 1000 });
    expect((sent.input.images as string[]).length).toBe(5);
    expect((sent.input.images as string[])[0]).toMatch(new RegExp(`^https://gw\\.test/v1/datasets/${id}/00\\.jpg\\?exp=\\d+&sig=`));

    expect((await env.call("POST", `/v1/characters/${id}/train`, {}, s.token)).status).toBe(409);
    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(JPG))).status).toBe(409);

    // the pictures go once it is trained
    expect(existsSync(datasetDir(env.cfg, id))).toBe(true);
    expect((await tidyCharacters(env.ctx)).datasets).toBe(1);
    expect(existsSync(datasetDir(env.cfg, id))).toBe(false);
    expect((await env.call("GET", `/v1/characters/${id}`, undefined, s.token)).body).toMatchObject({ status: "ready", imageCount: 5, images: [] });

    // retention keeps a live character's LoRA
    await env.db.query(`UPDATE jobs SET finished_at = now() - interval '40 days'`);
    await expireOutputs(env.ctx);
    expect(existsSync(join(env.cfg.FILES_DIR, t.body.trainingJob, "lora.safetensors"))).toBe(true);
  });

  it("refunds a failed training and lets it train again", async () => {
    const env = await setup();
    const s = await login(env);
    const id = await draft(env, s, 5);
    const before = (await getBalance(env.db, s.id)).totalMicro;
    env.provider.failNext = true;
    const t = await env.call("POST", `/v1/characters/${id}/train`, {}, s.token);
    expect(t.body.status).toBe("failed");
    expect(t.body.error).toMatch(/refunded/);
    expect((await getBalance(env.db, s.id)).totalMicro).toBe(before);
    expect(t.body.imageCount).toBe(5); // pictures kept for the retry
    expect((await tidyCharacters(env.ctx)).datasets).toBe(0);
    expect((await env.call("POST", `/v1/characters/${id}/train`, {}, s.token)).body.status).toBe("ready");
  });

  it("is internal: not in the catalogue, not runnable by model id, and has its own job limits", async () => {
    const env = await setup();
    const s = await login(env);
    expect((await env.call("GET", "/v1/models")).body.models.map((m: { id: string }) => m.id)).not.toContain("character-train");
    const direct = await env.call("POST", "/v1/generate", { model: "character-train", input: { images: Array(5).fill("https://example.com/a.jpg"), trigger: "abcdefgh", kind: "subject", steps: 500 } }, s.token);
    expect(direct.status).toBe(404);
    expect((await env.call("POST", "/v1/quote", { model: "character-train", input: {} })).status).toBe(404);

    // a training in progress does not take the user's slot for ordinary outputs, but only one trains at a time
    const id = await draft(env, s, 5);
    await env.db.query(
      `INSERT INTO jobs (id, user_id, model, input, status, cost_micro, paid_with, provider) VALUES ($1,$2,'character-train','{}','running',1,'credits','mock')`,
      ["0x" + "11".repeat(32), s.id],
    );
    expect((await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat" }, useFree: false }, s.token)).status).toBe(202);
    expect((await env.call("POST", `/v1/characters/${id}/train`, {}, s.token)).status).toBe(429);

    // every training slot busy: refused before any charge
    const o = await login(env);
    for (let i = 2; i < 4; i++) {
      await env.db.query(
        `INSERT INTO jobs (id, user_id, model, input, status, cost_micro, paid_with, provider) VALUES ($1,$2,'character-train','{}','running',1,'credits','mock')`,
        ["0x" + String(i).repeat(64), s.id],
      );
    }
    const oid = await draft(env, o, 5);
    const bal = (await getBalance(env.db, o.id)).totalMicro;
    expect((await env.call("POST", `/v1/characters/${oid}/train`, {}, o.token)).status).toBe(503);
    expect((await getBalance(env.db, o.id)).totalMicro).toBe(bal);
  });
});

describe("characters: using one", () => {
  it("sends the LoRA and the trigger to the worker, for its owner only, at the character price", async () => {
    const env = await setup();
    const s = await login(env);
    const other = await login(env);
    const id = await draft(env, s, 5);
    const pending = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat", character: id }, useFree: false }, s.token);
    expect(pending.status).toBe(409); // not trained yet
    const t = await env.call("POST", `/v1/characters/${id}/train`, {}, s.token);

    const q = await env.call("POST", "/v1/quote", { model: "z-image-turbo", input: { prompt: "x", character: id } });
    expect(q.body.priceUsd ?? q.body.price ?? q.body).toBeTruthy();
    const before = (await getBalance(env.db, s.id)).totalMicro;
    const g = await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "riding a bicycle in Paris", character: id, strength: 0.8 }, useFree: false }, s.token);
    expect(g.status).toBe(202);
    expect((await getBalance(env.db, s.id)).totalMicro).toBe(before - 15_000n);
    const sent = env.provider.submitted.at(-1)!.input;
    expect(sent.character).toBeUndefined();
    expect(sent.strength).toBeUndefined();
    expect(sent.prompt).toBe(`${t.body.trigger} copper robot, riding a bicycle in Paris`);
    expect(sent.lora).toMatchObject({ key: t.body.trainingJob, scale: 0.8 });
    expect(String((sent.lora as { url: string }).url)).toMatch(/\/v1\/files\/0x[0-9a-f]{64}\/lora\.safetensors\?exp=/);

    expect((await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat", character: id }, useFree: false }, other.token)).status).toBe(404);
    expect((await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat", character: "ch_nope" }, useFree: false }, s.token)).status).toBe(400);
    expect((await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat", character: id, strength: 3 }, useFree: false }, s.token)).status).toBe(400);

    // an agent finds it over MCP, and can use it with an API key
    const key = (await env.call("POST", "/v1/keys", { label: "agent" }, s.token)).body.key as string;
    const listed = await env.call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_characters", arguments: {} } }, key);
    expect(listed.body.result.structuredContent.characters).toEqual([
      { id, name: "Copper bot", kind: "subject", trigger: t.body.trigger, classWord: "copper robot", status: "ready", error: null, trainedAt: expect.any(String) },
    ]);
    expect((await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat", character: id }, useFree: false }, key)).status).toBe(202);
  });

  it("writes the trigger in only when the prompt lacks it", () => {
    expect(withTrigger("a photo of kavori12 at the beach", "kavori12", "subject")).toBe("a photo of kavori12 at the beach");
    expect(withTrigger("a lighthouse", "kavori12", "style")).toBe("a lighthouse, in the style of kavori12");
    expect(withTrigger("Kavori12 smiling", "kavori12", "subject")).toBe("Kavori12 smiling");
    expect(withTrigger("riding a bicycle", "kavori12", "subject", "woman")).toBe("kavori12 woman, riding a bicycle");
    expect(withTrigger("a lighthouse", "kavori12", "style", "woman")).toBe("a lighthouse, in the style of kavori12");
  });

  it("deletes the pictures and the LoRA with the character, and tidies drafts nobody trained", async () => {
    const env = await setup();
    const s = await login(env);
    const id = await draft(env, s, 5);
    const t = await env.call("POST", `/v1/characters/${id}/train`, {}, s.token);
    const lora = join(env.cfg.FILES_DIR, t.body.trainingJob, "lora.safetensors");
    expect(existsSync(lora)).toBe(true);
    expect((await env.call("DELETE", `/v1/characters/${id}`, undefined, s.token)).status).toBe(204);
    expect(existsSync(lora)).toBe(false);
    expect(existsSync(datasetDir(env.cfg, id))).toBe(false);
    expect((await env.call("GET", "/v1/characters", undefined, s.token)).body.characters).toHaveLength(0);
    expect((await env.call("POST", "/v1/generate", { model: "z-image-turbo", input: { prompt: "a cat", character: id }, useFree: false }, s.token)).status).toBe(404);
    expect((await env.call("DELETE", `/v1/characters/${id}`, undefined, s.token)).status).toBe(404);

    const old = await draft(env, s, 5);
    await env.db.query(`UPDATE characters SET created_at = now() - interval '8 days' WHERE id = $1`, [old]);
    const r = await tidyCharacters(env.ctx);
    expect(r.drafts).toBe(1);
    expect(existsSync(datasetDir(env.cfg, old))).toBe(false);
  });

  it("cannot be deleted while it trains, and its LoRA goes with it afterwards", async () => {
    const env = await setup();
    const s = await login(env);
    const id = await draft(env, s, 5);
    const t = await env.call("POST", `/v1/characters/${id}/train`, {}, s.token);
    await env.db.query(`UPDATE jobs SET status = 'running' WHERE id = $1`, [t.body.trainingJob]);
    expect((await env.call("DELETE", `/v1/characters/${id}`, undefined, s.token)).status).toBe(409);
    const lora = join(env.cfg.FILES_DIR, t.body.trainingJob, "lora.safetensors");
    await env.db.query(`UPDATE jobs SET status = 'done' WHERE id = $1`, [t.body.trainingJob]);
    expect((await env.call("DELETE", `/v1/characters/${id}`, undefined, s.token)).status).toBe(204);
    expect(existsSync(lora)).toBe(false);
  });
});

describe("characters: limits", () => {
  it("keeps pictures only for accounts that can pay to train, and few untrained characters each", async () => {
    const env = await setup();
    const s = await login(env);
    const poor = await login(env);
    await env.db.query(`UPDATE balances SET stable_micro = 1000000, token_micro = 0, yield_micro = 0, promo_micro = 0 WHERE user_id = $1`, [poor.id]);
    expect((await env.call("POST", "/v1/characters", { name: "x", classWord: "dog", consent: true }, poor.token)).status).toBe(402);

    for (let i = 0; i < 3; i++) await draft(env, s, 0);
    const fourth = await env.call("POST", "/v1/characters", { name: "x", classWord: "dog", consent: true }, s.token);
    expect(fourth.status).toBe(409);
    expect(fourth.body.error).toMatch(/untrained/);

    // money spent elsewhere after creating: no more uploads
    const id = (await env.call("GET", "/v1/characters", undefined, s.token)).body.characters[0].id;
    await env.db.query(`UPDATE balances SET stable_micro = 0, token_micro = 0, yield_micro = 0, promo_micro = 0 WHERE user_id = $1`, [s.id]);
    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(JPG))).status).toBe(402);
    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(Buffer.concat([JPG, Buffer.alloc(4 * 1024 * 1024)])))).status).toBe(413);
  });

  it("freezes the pictures while training starts, and removes a failed one after a week", async () => {
    const env = await setup();
    const s = await login(env);
    const id = await draft(env, s, 5);
    await env.db.query(`UPDATE characters SET train_claim = now() WHERE id = $1`, [id]);
    expect((await env.call("POST", `/v1/characters/${id}/images`, undefined, s.token, form(JPG))).status).toBe(409);
    expect((await env.call("DELETE", `/v1/characters/${id}/images/00.jpg`, undefined, s.token)).status).toBe(409);
    await env.db.query(`UPDATE characters SET train_claim = NULL WHERE id = $1`, [id]);

    env.provider.failNext = true;
    const t = await env.call("POST", `/v1/characters/${id}/train`, {}, s.token);
    expect(t.body.status).toBe("failed");
    expect((await tidyCharacters(env.ctx)).drafts).toBe(0); // kept for a retry
    await env.db.query(`UPDATE jobs SET finished_at = now() - interval '8 days' WHERE id = $1`, [t.body.trainingJob]);
    expect((await tidyCharacters(env.ctx)).drafts).toBe(1);
    expect(existsSync(datasetDir(env.cfg, id))).toBe(false);
    expect((await env.call("GET", `/v1/characters/${id}`, undefined, s.token)).status).toBe(404);
  });
});
