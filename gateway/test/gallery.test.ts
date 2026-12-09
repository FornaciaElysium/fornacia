import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyMessage, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";
import { buildApp } from "../src/app.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { openDb, type Db } from "../src/db.ts";
import { expireOutputs, type Ctx } from "../src/jobs.ts";
import { charge, credit, ensureUser, getBalance, grantPromo, refundCharge } from "../src/ledger.ts";
import { MockProvider } from "../src/providers/mock.ts";
import { recomputeThresholds, tierOf } from "../src/tiers.ts";
import { settleContests, weekEndMs, weekOf, weekStartMs } from "../src/gallery.ts";
import { mul1e18 } from "../src/workers/oracle.ts";
import { applyTransfers } from "../src/workers/tokenIndexer.ts";
import { distributeYield } from "../src/workers/yield.ts";

const E18 = 10n ** 18n;
const nowSec = () => Math.floor(Date.now() / 1000);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 7)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(100, 1)]);
const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVE"), Buffer.alloc(100, 2)]);

async function setup(over: Partial<Config> = {}) {
  const cfg = {
    ...loadConfig({ SIWE_DOMAIN: "app.test", CHAIN_ID: "99901" }),
    FILES_DIR: await mkdtemp(join(tmpdir(), "gw-gallery-")),
    PUBLIC_ORIGIN: "https://gw.test",
    ...over,
  };
  const db = await openDb("memory://");
  const provider = new MockProvider();
  const ctx: Ctx = { db, cfg, provider, tierOf: (w) => tierOf(db, cfg, w), providerHealthy: () => true };
  const app = buildApp(ctx, ({ address, message, signature }) => verifyMessage({ address, message, signature }));
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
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
  // holder line: $25 at $0.0001 per token = 250k tokens
  await db.query(`INSERT INTO token_prices (ts, usd_1e18, hype_usd, token_in_hype) VALUES (now(), $1, '1', '0.0001')`, [mul1e18("0.0001", "1").toString()]);
  await recomputeThresholds(db, cfg);
  return { cfg, db, provider, ctx, call, app };
}
type Env = Awaited<ReturnType<typeof setup>>;

async function login(env: Env, key: Hex = generatePrivateKey()) {
  const account = privateKeyToAccount(key);
  const { body: n } = await env.call("POST", "/v1/auth/nonce");
  const message = createSiweMessage({ address: account.address, chainId: 99901, domain: "app.test", nonce: n.nonce, uri: "https://app.test", version: "1", statement: n.statement });
  const res = await env.call("POST", "/v1/auth/verify", { message, signature: await account.signMessage({ message }) });
  expect(res.status).toBe(200);
  const wallet = account.address.toLowerCase();
  const id = (await ensureUser(env.db, wallet)).id;
  return { token: res.body.token as string, wallet, id };
}

/** A holder: enough tokens, held for two days (the tier uses the lowest balance of the last day). */
async function holder(env: Env) {
  const s = await login(env);
  await applyTransfers(env.db, [{ from: "0x0000000000000000000000000000000000000000", to: s.wallet, value: 300_000n * E18, ts: nowSec() - 2 * 86400 }]);
  return s;
}

/** A finished output of `model` owned by `s`, with `file` as its result. */
async function output(env: Env, s: { token: string; id: number }, model = "flux-schnell", file: Buffer = PNG, input: Record<string, unknown> = { prompt: "a marble bust" }) {
  await credit(env.db, s.id, "deposit", `d:${Math.random()}`, 1_000_000n);
  env.provider.nextOutput = { [model === "wan-video-small" ? "video_base64" : model === "chatterbox-tts" ? "audio_base64" : "image_base64"]: file.toString("base64") };
  const r = await env.call("POST", "/v1/generate", { model, input, useFree: false }, s.token);
  expect(r.status).toBe(202);
  expect(r.body.status).toBe("done");
  return r.body.id as string;
}

describe("gallery: publishing", () => {
  it("publishes only the owner's finished images and videos, once, with the prompt only if asked", async () => {
    const env = await setup();
    const a = await login(env);
    const b = await login(env);
    const img = await output(env, a);

    expect((await env.call("POST", `/v1/gallery/${img}`, {}, b.token)).status).toBe(404); // not b's output
    const pub = await env.call("POST", `/v1/gallery/${img}`, { showPrompt: false }, a.token);
    expect(pub.status).toBe(201);
    expect(pub.body).toMatchObject({ id: img, kind: "image", prompt: null, likes: 0, votes: 0, hidden: false });
    const again = await env.call("POST", `/v1/gallery/${img}`, { showPrompt: true }, a.token);
    expect(again.status).toBe(201);
    expect(again.body.prompt).toBeNull(); // publishing again changes nothing

    const vid = await output(env, a, "wan-video-small", MP4, { prompt: "waves", seconds: 2 });
    expect((await env.call("POST", `/v1/gallery/${vid}`, {}, a.token)).body).toMatchObject({ kind: "video", prompt: "waves" });

    const voice = await output(env, a, "chatterbox-tts", WAV, { text: "hello" });
    expect((await env.call("POST", `/v1/gallery/${voice}`, {}, a.token)).status).toBe(400);

    expect((await env.call("POST", `/v1/gallery/not-a-job`, {}, a.token)).status).toBe(404);
    expect((await env.call("POST", `/v1/gallery/${img}`, {})).status).toBe(401);

    // API keys cannot publish, like or report: those are for people with a wallet session
    const key = await env.call("POST", "/v1/keys", { label: "bot" }, a.token);
    expect((await env.call("POST", `/v1/gallery/${vid}`, {}, key.body.key)).status).toBe(403);
  });

  it("refuses a failed output and limits publishing per day", async () => {
    const env = await setup({ GALLERY_DAILY_PUBLISH: 2 });
    const a = await login(env);
    await credit(env.db, a.id, "deposit", "d:f", 1_000_000n);
    env.provider.failNext = true;
    const failed = await env.call("POST", "/v1/generate", { model: "flux-schnell", input: { prompt: "x" }, useFree: false }, a.token);
    expect((await env.call("POST", `/v1/gallery/${failed.body.id}`, {}, a.token)).status).toBe(409);

    for (let i = 0; i < 2; i++) expect((await env.call("POST", `/v1/gallery/${await output(env, a)}`, {}, a.token)).status).toBe(201);
    expect((await env.call("POST", `/v1/gallery/${await output(env, a)}`, {}, a.token)).status).toBe(429);
  });

  it("serves visible entries in public, pages them, and takes them down on unpublish", async () => {
    const env = await setup();
    const a = await login(env);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const id = await output(env, a);
      await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
      ids.push(id);
    }
    const p1 = await env.call("GET", "/v1/gallery?sort=new&limit=2");
    expect(p1.body.entries.map((e: { id: string }) => e.id)).toEqual([ids[4], ids[3]]);
    const p2 = await env.call("GET", `/v1/gallery?sort=new&limit=2&cursor=${encodeURIComponent(p1.body.next)}`);
    expect(p2.body.entries.map((e: { id: string }) => e.id)).toEqual([ids[2], ids[1]]);
    const p3 = await env.call("GET", `/v1/gallery?sort=new&limit=2&cursor=${encodeURIComponent(p2.body.next)}`);
    expect(p3.body.entries.map((e: { id: string }) => e.id)).toEqual([ids[0]]);
    expect(p3.body.next).toBeNull();
    expect(p1.body.entries[0]).toMatchObject({ author: a.wallet, url: `https://gw.test/v1/gallery/${ids[4]}/file`, prompt: "a marble bust" });

    const file = await env.call("GET", `/v1/gallery/${ids[0]}/file`);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-type")).toBe("image/png");
    expect(file.headers.get("cache-control")).toBe("public, max-age=300");

    expect((await env.call("GET", "/v1/gallery?sort=new&cursor=junk")).status).toBe(400);
    expect((await env.call("GET", "/v1/gallery?week=-1")).status).toBe(400);
    expect((await env.call("GET", "/v1/gallery?cursor=-5")).status).toBe(400);

    expect((await env.call("DELETE", `/v1/gallery/${ids[0]}`, undefined, a.token)).status).toBe(204);
    expect((await env.call("GET", `/v1/gallery/${ids[0]}/file`)).status).toBe(404);
    const unpublishedRaw = await env.call("GET", `/v1/gallery/${ids[1]}/file`);
    expect(unpublishedRaw.status).toBe(200);
    // an output that was never published is not public
    const priv = await output(env, a);
    expect((await env.call("GET", `/v1/gallery/${priv}/file`)).status).toBe(404);
  });
});

describe("gallery: likes, votes and reports", () => {
  it("counts every like, but only holder likes as votes; never one's own", async () => {
    const env = await setup();
    const a = await login(env);
    const id = await output(env, a);
    await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    const h = await holder(env);
    const p = await login(env); // no tokens

    expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, a.token)).status).toBe(400);
    expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, h.token)).body).toEqual({ likes: 1, votes: 1, liked: true });
    expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, h.token)).body).toEqual({ likes: 1, votes: 1, liked: true }); // once
    expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, p.token)).body).toEqual({ likes: 2, votes: 1, liked: true });

    const seen = await env.call("GET", "/v1/gallery?sort=new", undefined, p.token);
    expect(seen.body.entries[0].liked).toBe(true);
    expect((await env.call("GET", "/v1/gallery?sort=new")).body.entries[0].liked).toBeUndefined();

    expect((await env.call("DELETE", `/v1/gallery/${id}/like`, undefined, h.token)).body).toEqual({ likes: 1, votes: 0, liked: false });
    expect((await env.call("DELETE", `/v1/gallery/${id}/like`, undefined, h.token)).body).toEqual({ likes: 1, votes: 0, liked: false });
    expect((await env.call("POST", `/v1/gallery/0x${"ab".repeat(32)}/like`, {}, h.token)).status).toBe(404);
  });

  it("hides an entry after enough reports until a moderator decides, and keeps it hidden from its owner's republish", async () => {
    const env = await setup({ GALLERY_HIDE_REPORTS: 2 });
    const mod = await login(env);
    env.cfg.ADMIN_WALLETS = ` ${mod.wallet.toUpperCase().replace("0X", "0x")} , 0x0000000000000000000000000000000000000001`;
    const a = await login(env);
    const id = await output(env, a);
    await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    const r1 = await login(env);
    const r2 = await login(env);

    expect((await env.call("POST", `/v1/gallery/${id}/report`, { reason: "spam" }, a.token)).status).toBe(400); // own
    expect((await env.call("POST", `/v1/gallery/${id}/report`, { reason: "spam" }, r1.token)).body).toEqual({ hidden: false });
    expect((await env.call("POST", `/v1/gallery/${id}/report`, { reason: "again" }, r1.token)).body).toEqual({ hidden: false }); // one per wallet
    expect((await env.call("POST", `/v1/gallery/${id}/report`, { reason: "gross" }, r2.token)).body).toEqual({ hidden: true });

    expect((await env.call("GET", `/v1/gallery/${id}/file`)).status).toBe(404);
    expect((await env.call("GET", "/v1/gallery?sort=new")).body.entries).toHaveLength(0);
    expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, r1.token)).status).toBe(404);
    expect((await env.call("GET", "/v1/gallery/mine", undefined, a.token)).body.entries[0]).toMatchObject({ id, hidden: true });

    // the owner cannot unpublish and republish to escape the review
    expect((await env.call("DELETE", `/v1/gallery/${id}`, undefined, a.token)).status).toBe(204);
    expect((await env.call("POST", `/v1/gallery/${id}`, {}, a.token)).body.hidden).toBe(true);

    expect((await env.call("GET", "/v1/gallery/review", undefined, r1.token)).status).toBe(403);
    expect((await env.call("POST", `/v1/gallery/${id}/moderate`, { hidden: false }, r1.token)).status).toBe(403);
    const queue = await env.call("GET", "/v1/gallery/review", undefined, mod.token);
    expect(queue.body.entries[0]).toMatchObject({ id, hidden: true, reports: 2, reasons: ["gross", "spam"] }); // newest first
    expect((await env.call("GET", "/v1/me", undefined, mod.token)).body.admin).toBe(true);
    expect((await env.call("GET", "/v1/me", undefined, a.token)).body.admin).toBe(false);

    expect((await env.call("POST", `/v1/gallery/${id}/moderate`, { hidden: "no" }, mod.token)).status).toBe(400);
    expect((await env.call("POST", `/v1/gallery/${id}/moderate`, { hidden: false }, mod.token)).body).toEqual({ hidden: false });
    expect((await env.call("GET", `/v1/gallery/${id}/file`)).status).toBe(200);
    expect((await env.call("GET", "/v1/gallery/review", undefined, mod.token)).body.entries).toHaveLength(0);
    // reviewed: more reports no longer hide it, but a new report puts it back in the queue
    const r3 = await login(env);
    expect((await env.call("POST", `/v1/gallery/${id}/report`, { reason: "still bad" }, r3.token)).body).toEqual({ hidden: false });
    const again = await env.call("GET", "/v1/gallery/review", undefined, mod.token);
    expect(again.body.entries).toHaveLength(1);
    expect(again.body.entries[0]).toMatchObject({ id, hidden: false, reports: 3, reasons: ["still bad", "gross", "spam"] });
    // moderators see the media through a signed link, since a hidden entry has no public file
    expect(again.body.entries[0].url).toMatch(new RegExp(`^https://gw\\.test/v1/files/${id}/[^?]+\\?exp=\\d+&sig=`));
    expect((await env.call("POST", `/v1/gallery/${id}/moderate`, { hidden: true }, mod.token)).body).toEqual({ hidden: true });
    expect((await env.call("GET", "/v1/gallery/review", undefined, mod.token)).body.entries).toHaveLength(0);
    expect((await env.call("POST", `/v1/gallery/0x${"cd".repeat(32)}/moderate`, { hidden: true }, mod.token)).status).toBe(404);
  });

  it("withdraws, rather than deletes, an entry with reports nobody has reviewed", async () => {
    const env = await setup({ GALLERY_HIDE_REPORTS: 3 });
    const a = await login(env);
    const id = await output(env, a);
    await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    const r1 = await login(env);
    expect((await env.call("POST", `/v1/gallery/${id}/report`, { reason: "spam" }, r1.token)).body).toEqual({ hidden: false });

    expect((await env.call("DELETE", `/v1/gallery/${id}`, undefined, a.token)).status).toBe(204);
    expect((await env.call("GET", `/v1/gallery/${id}/file`)).status).toBe(404);
    // republishing brings back the same, hidden entry: the report is not wiped
    expect((await env.call("POST", `/v1/gallery/${id}`, {}, a.token)).body).toMatchObject({ id, hidden: true });
    expect((await env.db.query(`SELECT reports FROM gallery WHERE job_id = $1`, [id])).rows[0]!.reports).toBe(1);

    // an entry with no reports is simply deleted, likes and all
    const clean = await output(env, a);
    await env.call("POST", `/v1/gallery/${clean}`, {}, a.token);
    await env.call("POST", `/v1/gallery/${clean}/like`, {}, r1.token);
    expect((await env.call("DELETE", `/v1/gallery/${clean}`, undefined, a.token)).status).toBe(204);
    expect(Number((await env.db.query(`SELECT COUNT(*) AS n FROM gallery_likes WHERE job_id = $1`, [clean])).rows[0]!.n)).toBe(0);
    expect((await env.call("POST", `/v1/gallery/${clean}`, {}, a.token)).body).toMatchObject({ id: clean, hidden: false, likes: 0 });
  });

  it("marks the viewer's own entries, and keeps closed-week votes final", async () => {
    const env = await setup();
    const a = await login(env);
    const v = await login(env);
    const id = await output(env, a);
    await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    expect((await env.call("GET", "/v1/gallery?sort=new", undefined, a.token)).body.entries[0].mine).toBe(true);
    expect((await env.call("GET", "/v1/gallery?sort=new", undefined, v.token)).body.entries[0].mine).toBe(false);
    expect((await env.call("GET", "/v1/gallery?sort=new")).body.entries[0].mine).toBeUndefined();

    // move the entry and the like into last week: the like was cast before that week closed
    const last = weekOf(Date.now()) - 1;
    await env.call("POST", `/v1/gallery/${id}/like`, {}, v.token);
    await env.db.query(`UPDATE gallery SET week = $2 WHERE job_id = $1`, [id, last]);
    await env.db.query(`UPDATE gallery_likes SET created_at = $2 WHERE job_id = $1`, [id, new Date(weekStartMs(last) + 3_600_000).toISOString()]);
    expect((await env.call("DELETE", `/v1/gallery/${id}/like`, undefined, v.token)).status).toBe(409);
    // a like cast after the close can still be taken back
    await env.db.query(`UPDATE gallery_likes SET created_at = now() WHERE job_id = $1`, [id]);
    expect((await env.call("DELETE", `/v1/gallery/${id}/like`, undefined, v.token)).body).toMatchObject({ likes: 0, liked: false });
  });
});

describe("gallery: files", () => {
  it("serves byte ranges so videos can seek, and refuses ranges past the end", async () => {
    const env = await setup();
    const a = await login(env);
    const vid = await output(env, a, "wan-video-small", MP4, { prompt: "waves", seconds: 2 });
    await env.call("POST", `/v1/gallery/${vid}`, {}, a.token);
    const get = (range?: string) => env.app.request(`/v1/gallery/${vid}/file`, { headers: range ? { range } : {} });

    const whole = await get();
    expect(whole.status).toBe(200);
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(MP4);

    const head = await get("bytes=0-3");
    expect(head.status).toBe(206);
    expect(head.headers.get("content-range")).toBe(`bytes 0-3/${MP4.length}`);
    expect(head.headers.get("content-length")).toBe("4");
    expect(Buffer.from(await head.arrayBuffer())).toEqual(MP4.subarray(0, 4));

    const open = await get("bytes=100-");
    expect(open.status).toBe(206);
    expect(Buffer.from(await open.arrayBuffer())).toEqual(MP4.subarray(100));

    const tail = await get("bytes=-10");
    expect(Buffer.from(await tail.arrayBuffer())).toEqual(MP4.subarray(MP4.length - 10));

    const past = await get(`bytes=${MP4.length}-`);
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe(`bytes */${MP4.length}`);

    // a range we do not understand (several ranges, other units) gets the whole file
    expect((await get("bytes=0-1,4-5")).status).toBe(200);
    expect((await get("items=0-1")).status).toBe(200);
  });
});

describe("gallery: retention", () => {
  it("keeps the files of visible entries and of entries awaiting review; a moderator's removal lets them expire", async () => {
    const env = await setup();
    const a = await login(env);
    const shown = await output(env, a);
    const removed = await output(env, a);
    const pending = await output(env, a);
    const priv = await output(env, a);
    for (const id of [shown, removed, pending]) await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    await env.db.query(`UPDATE gallery SET hidden = true, reviewed = true WHERE job_id = $1`, [removed]); // a moderator took it down
    await env.db.query(`UPDATE gallery SET hidden = true, reports = 3 WHERE job_id = $1`, [pending]); // hidden by reports, not yet reviewed
    await env.db.query(`UPDATE jobs SET finished_at = now() - interval '31 days'`);

    const r = await expireOutputs(env.ctx);
    expect(r).toEqual({ marked: 2, removed: 2 });
    expect(existsSync(join(env.cfg.FILES_DIR, shown))).toBe(true);
    expect(existsSync(join(env.cfg.FILES_DIR, pending))).toBe(true);
    expect(existsSync(join(env.cfg.FILES_DIR, removed))).toBe(false);
    expect(existsSync(join(env.cfg.FILES_DIR, priv))).toBe(false);
    expect((await env.call("GET", `/v1/gallery/${shown}/file`)).status).toBe(200);

    await env.call("DELETE", `/v1/gallery/${shown}`, undefined, a.token);
    await env.db.query(`UPDATE gallery SET reviewed = true WHERE job_id = $1`, [pending]); // the moderator kept it down
    expect(await expireOutputs(env.ctx)).toEqual({ marked: 2, removed: 2 });
    expect(existsSync(join(env.cfg.FILES_DIR, pending))).toBe(false);
  });
});

describe("contest", () => {
  const week = weekOf(Date.now());
  const after = (w: number, hours: number) => weekEndMs(w) + hours * 3_600_000;

  it("uses Monday-to-Monday UTC weeks", () => {
    expect(new Date(weekStartMs(week)).getUTCDay()).toBe(1);
    expect(new Date(weekStartMs(week)).toISOString()).toMatch(/T00:00:00.000Z$/);
    expect(weekEndMs(week) - weekStartMs(week)).toBe(7 * 86_400_000);
    expect(weekOf(weekStartMs(week))).toBe(week);
    expect(weekOf(weekEndMs(week) - 1)).toBe(week);
    expect(weekOf(Date.UTC(2026, 11, 7))).toBe(weekOf(Date.UTC(2026, 11, 13, 23, 59))); // Mon 7 .. Sun 13 Dec 2026
    expect(weekOf(Date.UTC(2026, 11, 14))).toBe(weekOf(Date.UTC(2026, 11, 7)) + 1);
  });

  it("ranks by holder votes cast before the close, one prize per wallet, pays bonus credit once", async () => {
    const env = await setup({ CONTEST_PRIZES_USD: "20,10,5", CONTEST_MIN_VOTES: 2, CONTEST_SETTLE_DELAY_HOURS: 12 });
    const [a, b, c] = [await login(env), await login(env), await login(env)];
    const pub = async (s: Awaited<ReturnType<typeof login>>) => {
      const id = await output(env, s);
      await env.call("POST", `/v1/gallery/${id}`, {}, s.token);
      return id;
    };
    const a1 = await pub(a);
    const a2 = await pub(a);
    const b1 = await pub(b);
    const c1 = await pub(c);
    const voters = [await holder(env), await holder(env), await holder(env), await holder(env)];
    const outsider = await login(env);
    const vote = async (id: string, vs: { token: string }[]) => {
      for (const v of vs) expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, v.token)).status).toBe(200);
    };
    await vote(a1, voters); // 4
    await vote(a2, voters.slice(0, 3)); // 3, but a already places with a1
    await vote(b1, voters.slice(0, 2)); // 2
    await vote(c1, [voters[0]!, outsider]); // 1 vote, 2 likes: below the minimum

    const lead = await env.call("GET", "/v1/contest");
    expect(lead.body).toMatchObject({ week, prizesUsd: ["20.00", "10.00", "5.00"], minVotes: 2, settleDelayHours: 12 });
    expect(lead.body.leaders.map((e: { id: string }) => e.id)).toEqual([a1, a2, b1, c1]);

    // a vote after the close does not count for that week
    await env.db.query(`UPDATE gallery_likes SET created_at = $1 WHERE job_id = $2 AND user_id = $3`, [new Date(weekEndMs(week) + 1000).toISOString(), b1, voters[1]!.id]);

    expect(await settleContests(env.ctx, after(week, 11))).toEqual([]); // still in the review window
    const out = await settleContests(env.ctx, after(week, 12));
    expect(out).toHaveLength(1);
    expect(out[0]!.winners.map((w) => [w.rank, w.id, w.votes, w.prizeUsd])).toEqual([[1, a1, 4, "20.00"]]); // b1 fell to 1 vote
    expect(await settleContests(env.ctx, after(week, 13))).toEqual([]); // once

    const balA = await getBalance(env.db, a.id);
    expect(balA.promoMicro).toBe(20_000_000n);
    expect((await getBalance(env.db, b.id)).promoMicro).toBe(0n);

    const res = await env.call("GET", "/v1/contest");
    expect(res.body.results[0]).toMatchObject({ week, winners: [{ rank: 1, id: a1, author: a.wallet, votes: 4, prizeUsd: "20.00" }] });
    expect(res.body.results[0].winners[0].userId).toBeUndefined();
  });

  it("waits for a moderator on report-hidden entries; removed entries never place; nobody qualifying pays nothing", async () => {
    const env = await setup({ CONTEST_MIN_VOTES: 1, CONTEST_SETTLE_DELAY_HOURS: 0 });
    const a = await login(env);
    const id = await output(env, a);
    await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    const v = await holder(env);
    await env.call("POST", `/v1/gallery/${id}/like`, {}, v.token);
    await env.db.query(`UPDATE gallery SET hidden = true, reports = 3 WHERE job_id = $1`, [id]);
    expect(await settleContests(env.ctx, after(week, 0))).toEqual([]); // hidden by reports, not reviewed yet
    await env.db.query(`UPDATE gallery SET reviewed = true, reviewed_reports = reports WHERE job_id = $1`, [id]);
    expect(await settleContests(env.ctx, after(week, 0))).toEqual([{ week, winners: [] }]);
    expect((await getBalance(env.db, a.id)).promoMicro).toBe(0n);
  });

  it("re-checks every voter at the close: a wallet that sold before it no longer counts", async () => {
    const env = await setup({ CONTEST_PRIZES_USD: "20", CONTEST_MIN_VOTES: 2, CONTEST_SETTLE_DELAY_HOURS: 0 });
    const a = await login(env);
    const id = await output(env, a);
    await env.call("POST", `/v1/gallery/${id}`, {}, a.token);
    const [v1, v2] = [await holder(env), await holder(env)];
    for (const v of [v1, v2]) expect((await env.call("POST", `/v1/gallery/${id}/like`, {}, v.token)).body.liked).toBe(true);
    expect((await env.call("GET", "/v1/contest")).body.leaders[0]).toMatchObject({ id, votes: 2 });

    // v2 passes the whole bag on during the last day of the week
    const sold = Math.floor(weekEndMs(week) / 1000) - 3600;
    await applyTransfers(env.db, [{ from: v2.wallet, to: "0x00000000000000000000000000000000000000bb", value: 300_000n * E18, ts: sold }]);
    expect(await settleContests(env.ctx, after(week, 0))).toEqual([{ week, winners: [] }]); // 1 vote is below the minimum
    expect((await getBalance(env.db, a.id)).promoMicro).toBe(0n);
  });
});

describe("bonus credit", () => {
  it("is spent after stake credit and before the rest, refunded exactly, and never counted as revenue", async () => {
    const env = await setup();
    const u = await ensureUser(env.db, "0x00000000000000000000000000000000000000aa");
    await credit(env.db, u.id, "deposit", "d:1", 5_000_000n);
    expect(await grantPromo(env.db, u.id, "contest:1:1", 2_000_000n)).toBe(true);
    expect(await grantPromo(env.db, u.id, "contest:1:1", 2_000_000n)).toBe(false);
    await env.db.query(`UPDATE balances SET yield_micro = 1000000 WHERE user_id = $1`, [u.id]);
    expect((await getBalance(env.db, u.id)).totalMicro).toBe(8_000_000n);

    const c = await env.db.tx((q) => charge(q, u.id, "job:x", 2_500_000n));
    expect(c).toEqual({ yieldMicro: 1_000_000n, promoMicro: 1_500_000n, tokenMicro: 0n, burnUnits: 0n });
    let b = await getBalance(env.db, u.id);
    expect([b.yieldMicro, b.promoMicro, b.stableMicro]).toEqual([0n, 500_000n, 5_000_000n]);
    await env.db.tx((q) => refundCharge(q, u.id, "job:x", 2_500_000n, c));
    b = await getBalance(env.db, u.id);
    expect([b.yieldMicro, b.promoMicro, b.stableMicro]).toEqual([1_000_000n, 2_000_000n, 5_000_000n]);

    // a job paid entirely with bonus credit adds nothing to the paid revenue that funds stake credit
    const s = await login(env);
    await grantPromo(env.db, s.id, "contest:2:1", 1_000_000n);
    env.provider.nextOutput = { image_base64: PNG.toString("base64") };
    const job = await env.call("POST", "/v1/generate", { model: "flux-schnell", input: { prompt: "x" }, useFree: false }, s.token);
    expect(job.body.status).toBe("done");
    const row = (await env.db.query(`SELECT promo_micro, cost_micro FROM jobs WHERE id = $1`, [job.body.id])).rows[0]!;
    expect(String(row.promo_micro)).toBe(String(row.cost_micro));
    env.cfg.STAKING_ADDRESS = "0x0000000000000000000000000000000000000005";
    const today = Math.floor(Date.now() / 86_400_000);
    const y = await distributeYield(env.db, { ...env.cfg, YIELD_MIN_DAILY_USD: 0 }, today + 1);
    expect(y?.revenueMicro ?? 0n).toBe(0n);
    const st = await env.call("GET", "/v1/stats");
    expect(st.body.outputs.paidUsd).toBe("0.00"); // nor in the public ledger's paid total
    expect((await env.call("GET", "/v1/me", undefined, s.token)).body.bonusUsd).toBe((1 - Number(row.cost_micro) / 1e6).toFixed(6));
  });
});
