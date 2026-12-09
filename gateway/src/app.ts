import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { bodyLimit } from "hono/body-limit";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Hex } from "viem";
import { AuthError, authenticate, createApiKey, issueNonce, sha256, signIn, siweStatement, type Principal, type SignatureVerifier } from "./auth.ts";
import { brand } from "./brand.ts";
import { InsufficientCredits, getBalance } from "./ledger.ts";
import { createJob, JobError, listJobs, pollJob, type Ctx } from "./jobs.ts";
import { models } from "./models.ts";
import { loadThresholds, PERKS, TIER_ORDER, type TierStatus } from "./tiers.ts";
import { receiptProof } from "./workers/receipts.ts";
import { stakedOf } from "./workers/tokenIndexer.ts";
import { latestYield } from "./workers/yield.ts";
import { capacity, podRow, podView, POD_GPUS, POD_IMAGES, startPod, stopPod, type PodCtx, type PodRow } from "./pods.ts";
import { checkSignature, checkUploadToken, contentTypeOf, jobDir, saveFile, validJobId, validName } from "./files.ts";
import { mcpHandler, modelCatalogue, quote } from "./mcp.ts";
import { openApi } from "./openapi.ts";
import { skillMarkdown } from "./skill.ts";
import { cachedStats } from "./stats.ts";
import { addImages, checkDatasetSignature, createCharacter, datasetDir, deleteCharacter, getCharacter, listCharacters, MAX_IMAGE_BYTES, MAX_IMAGES_PER_UPLOAD, removeImage, startTraining, trainPriceUsd } from "./characters.ts";
import { contestView, galleryFile, isAdmin, like, listGallery, moderate, myEntries, publish, report, reviewQueue, unpublish } from "./gallery.ts";
import { isX402Job, payAndRun, PaymentError, priceOf, requirements, X402_VERSION, type Rail } from "./x402.ts";

type Env = { Variables: { who: Principal } };

const usd = (micro: bigint | string) => (Number(micro) / 1e6).toFixed(6);
const priceUsd = (p1e18: bigint) => (Number(p1e18 / 10n ** 6n) / 1e12).toPrecision(6);

function tierView(t: TierStatus) {
  return {
    tier: t.tier,
    title: t.perks.title,
    heldTokens: t.heldTokens.toString(),
    perks: { ...t.perks, freeDailyUsd: usd(t.perks.freeDailyMicro), freeDailyMicro: undefined },
    next: t.next ? { tier: t.next.tier, tokensMore: t.next.tokensMore.toString() } : null,
  };
}

/** Fixed one-minute windows per user; the limit comes from the user's tier. */
function rateLimiter() {
  const hits = new Map<number, { window: number; n: number }>();
  return (userId: number, limit: number): boolean => {
    const window = Math.floor(Date.now() / 60_000);
    const h = hits.get(userId);
    if (!h || h.window !== window) {
      // Prune only entries from past windows: clearing the whole map would reset every user's
      // count, which a flood of fresh accounts could trigger on purpose.
      if (hits.size > 50_000) for (const [id, e] of hits) if (e.window !== window) hits.delete(id);
      hits.set(userId, { window, n: 1 });
      return true;
    }
    h.n++;
    return h.n <= limit;
  };
}

/**
 * Client IP for per-IP limits. Behind our proxy (the only way in: the port is bound to localhost)
 * the last X-Forwarded-For hop is the address the proxy itself saw: the proxy appends it, so a
 * client cannot choose it. X-Real-IP comes second: a proxy that trusts its clients' forwarded
 * headers (Traefik with forwardedHeaders.insecure, or trusted IPs) passes a client's own X-Real-IP
 * through, which would let anyone pick a fresh rate-limit bucket per request.
 */
export function clientIp(h: (name: string) => string | undefined): string {
  const last = h("x-forwarded-for")?.split(",").pop()?.trim();
  const ip = last || h("x-real-ip")?.trim();
  return ip ? ip.slice(0, 64) : "local";
}

/** A JSON object body, or {} for anything else (no body, bad JSON, null, an array, a string). */
async function jsonObject(c: Context): Promise<Record<string, unknown>> {
  const b: unknown = await c.req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
}

function ipLimiter(limit: number) {
  const hits = new Map<string, { window: number; n: number }>();
  return (ip: string): boolean => {
    const window = Math.floor(Date.now() / 60_000);
    const h = hits.get(ip);
    if (!h || h.window !== window) {
      if (hits.size > 200_000) hits.clear();
      hits.set(ip, { window, n: 1 });
      return true;
    }
    return ++h.n <= limit;
  };
}

/**
 * Streams a file, honouring a single "bytes=" range so browsers (Safari on iOS in particular)
 * can play and seek videos. Anything it cannot parse falls back to the whole file.
 */
export function fileResponse(path: string, size: number, rangeHeader: string | undefined, headers: Record<string, string>): Response {
  const base = { ...headers, "accept-ranges": "bytes" };
  const m = rangeHeader ? /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim()) : null;
  if (m && (m[1] !== "" || m[2] !== "")) {
    let start: number;
    let end: number;
    if (m[1] === "") {
      // suffix range: the last N bytes
      const n = Number(m[2]);
      start = Math.max(0, size - n);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || size === 0 || start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
    }
    return new Response(Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream, {
      status: 206,
      headers: { ...base, "content-length": String(end - start + 1), "content-range": `bytes ${start}-${end}/${size}` },
    });
  }
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { headers: { ...base, "content-length": String(size) } });
}

export function buildApp(ctx: Ctx, verify: SignatureVerifier, opts: { mcpWaitMs?: number; x402?: Rail | Rail[] } = {}) {
  const app = new Hono<Env>();
  const { db, cfg } = ctx;

  app.onError((err, c) => {
    if (err instanceof JobError) return c.json({ error: err.message }, err.status);
    if (err instanceof InsufficientCredits) {
      return c.json({ error: "insufficient credits", neededUsd: usd(err.needed), availableUsd: usd(err.available) }, 402);
    }
    if (err instanceof AuthError) return c.json({ error: err.message }, 401);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  const origins = cfg.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean);
  if (origins.length) {
    app.use("/v1/*", cors({ origin: origins, allowHeaders: ["authorization", "content-type"], allowMethods: ["GET", "POST", "DELETE", "OPTIONS"], maxAge: 600 }));
    // the website reads the x402 status (networks, treasury); paying stays server-to-server
    app.use("/x402", cors({ origin: origins, allowMethods: ["GET", "OPTIONS"], maxAge: 600 }));
  }

  // Requests are small JSON; only worker uploads (checked against MAX_UPLOAD_MB in their route) and
  // character pictures (checked in theirs) are big.
  const smallBody = bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: "request body too large" }, 413) });
  const characterImagesRe = /^\/v1\/characters\/ch_[0-9a-f]{24}\/images$/;
  app.use("*", async (c, next) =>
    (c.req.method === "PUT" && c.req.path.startsWith("/v1/upload/")) || (c.req.method === "POST" && characterImagesRe.test(c.req.path)) ? next() : smallBody(c, next),
  );

  // per-IP limit on everything except worker uploads (those carry a per-job token). Gallery files
  // get their own, roomier budget: one gallery page loads dozens of them, and a video seeks in ranges.
  const ipAllow = ipLimiter(cfg.IP_RATE_PER_MIN);
  const galleryAllow = ipLimiter(cfg.IP_RATE_PER_MIN * 10);
  const galleryFileRe = /^\/v1\/gallery\/0x[0-9a-f]{64}\/file$/;
  app.use("*", async (c, next) => {
    if (c.req.method === "PUT" && c.req.path.startsWith("/v1/upload/")) return next();
    const allow = (c.req.method === "GET" || c.req.method === "HEAD") && galleryFileRe.test(c.req.path) ? galleryAllow : ipAllow;
    if (!allow(clientIp((n) => c.req.header(n)))) {
      c.header("retry-after", "60");
      return c.json({ error: "too many requests from this address" }, 429);
    }
    return next();
  });

  // ---------------------------------------------------------------- public
  app.get("/v1/health", (c) => c.json({ ok: true, name: brand.name, provider: ctx.provider.name, freeOutputs: ctx.providerHealthy() }));

  app.get("/v1/models", (c) => c.json({ models: modelCatalogue(ctx) }));

  /** The list price of one output, without running it. */
  app.post("/v1/quote", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { model?: string; input?: unknown } | null;
    if (!body?.model) throw new JobError(400, "model required");
    return c.json(quote(body.model, body.input));
  });

  app.get("/v1/openapi.json", (c) => c.json(openApi(cfg.PUBLIC_ORIGIN)));

  /** Usage in public: outputs, rental hours, burns, receipt roots and Earn, each with its onchain tx. */
  const stats = cachedStats(db, cfg);
  app.get("/v1/stats", async (c) => c.json(await stats()));

  // Instructions for coding agents (Claude Code, Codex, Cursor...): how to call us and when to ask first.
  app.get("/skill.md", (c) => {
    c.header("content-type", "text/markdown; charset=utf-8");
    c.header("cache-control", "public, max-age=300");
    return c.body(skillMarkdown(cfg.PUBLIC_ORIGIN));
  });

  app.get("/v1/pricing", (c) =>
    c.json({
      unit: "USD (list price)",
      depositBonusBps: cfg.CREDIT_BONUS_BPS,
      tokenPaymentBonusBps: cfg.TOKEN_PAY_BONUS_BPS,
      examples: models.map((m) => {
        // the cheapest valid input, so "from" really is the lowest price
        const sample =
          m.kind === "3d" ? { imageUrl: "https://example.com/a.png" }
          : m.kind === "audio" ? { text: "x" }
          : m.kind === "video" ? { prompt: "x", seconds: 2 }
          : { prompt: "x" };
        const base = m.input.safeParse(sample);
        return { model: m.id, fromUsd: base.success ? usd(m.priceMicro(base.data)) : null };
      }),
    }),
  );

  app.get("/v1/tiers", async (c) => {
    const s = await loadThresholds(db);
    const usdFor = { holder: cfg.TIER_HOLDER_USD, pro: cfg.TIER_PRO_USD, elite: cfg.TIER_ELITE_USD } as const;
    return c.json({
      basis: `lowest balance held over the last ${cfg.TIER_HOLD_HOURS}h; token amounts follow the ${cfg.TIER_PRICE_DAYS}-day average price, recomputed daily`,
      priceUsd: s ? priceUsd(s.current.priceUsd1e18) : null,
      computedAt: s ? new Date(s.current.computedAt * 1000).toISOString() : null,
      tiers: TIER_ORDER.map((id) => ({
        id,
        title: PERKS[id].title,
        usd: id === "none" ? 0 : usdFor[id],
        tokens: id === "none" ? "0" : s ? s.current[id].toString() : null,
        perks: { ...PERKS[id], freeDailyUsd: usd(PERKS[id].freeDailyMicro), freeDailyMicro: undefined },
      })),
    });
  });

  app.post("/v1/auth/nonce", async (c) =>
    c.json({ nonce: await issueNonce(db), domain: cfg.SIWE_DOMAIN, chainId: cfg.CHAIN_ID, statement: siweStatement() }),
  );

  app.post("/v1/auth/verify", async (c) => {
    const body = await jsonObject(c);
    if (typeof body.message !== "string" || typeof body.signature !== "string" || !body.message || !body.signature) {
      throw new AuthError("message and signature required");
    }
    if (!/^0x[0-9a-fA-F]{2,}$/.test(body.signature)) throw new AuthError("bad signature");
    const { token, user } = await signIn(db, cfg, verify, body.message, body.signature as Hex);
    return c.json({ token, wallet: user.wallet });
  });

  // Result files: signed, expiring links (no login needed, so they can be shared or embedded).
  app.get("/v1/files/:jobId/:name", async (c) => {
    const { jobId, name } = c.req.param();
    if (!validJobId(jobId) || !validName(name)) return c.json({ error: "not found" }, 404);
    if (!checkSignature(cfg, jobId, name, c.req.query("exp") ?? "", c.req.query("sig") ?? "")) return c.json({ error: "link expired or invalid" }, 403);
    const path = join(jobDir(cfg, jobId), name);
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) return c.json({ error: "not found (results are kept for " + cfg.FILE_RETENTION_DAYS + " days)" }, 404);
    return fileResponse(path, st.size, c.req.header("range"), {
      "content-type": contentTypeOf(name),
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-disposition": `inline; filename="${name}"`,
    });
  });

  // Character training pictures: signed links for the training worker and the owner's own page.
  app.get("/v1/datasets/:id/:name", async (c) => {
    const { id, name } = c.req.param();
    if (!checkDatasetSignature(cfg, id, name, c.req.query("exp") ?? "", c.req.query("sig") ?? "")) return c.json({ error: "link expired or invalid" }, 403);
    const path = join(datasetDir(cfg, id), name);
    const st = await stat(path).catch(() => null);
    if (!st?.isFile()) return c.json({ error: "not found" }, 404);
    return fileResponse(path, st.size, c.req.header("range"), {
      "content-type": contentTypeOf(name),
      "cache-control": "private, max-age=600",
      "x-content-type-options": "nosniff",
    });
  });

  // Workers upload large results here with the per-job token they were given.
  // bodyLimit also stops chunked bodies that carry no content-length
  const uploadLimit = bodyLimit({ maxSize: cfg.MAX_UPLOAD_MB * 1024 * 1024, onError: (c) => c.json({ error: "too large" }, 413) });
  app.put("/v1/upload/:jobId/:name", uploadLimit, async (c) => {
    const { jobId, name } = c.req.param();
    if (!validJobId(jobId) || !validName(name)) return c.json({ error: "bad name" }, 400);
    if (!checkUploadToken(cfg, jobId, c.req.header("x-upload-token") ?? "")) return c.json({ error: "forbidden" }, 403);
    const job = await db.query(`SELECT status FROM jobs WHERE id = $1`, [jobId]);
    // "queued" too: a fast worker can finish before the gateway has stored the provider reference.
    const st = job.rows[0]?.status;
    if (st !== "running" && st !== "queued") return c.json({ error: "job is not running" }, 409);
    const max = cfg.MAX_UPLOAD_MB * 1024 * 1024;
    if (Number(c.req.header("content-length") ?? 0) > max) return c.json({ error: "too large" }, 413);
    const data = Buffer.from(await c.req.arrayBuffer());
    if (data.length > max) return c.json({ error: "too large" }, 413);
    const f = await saveFile(cfg, jobId, name, data);
    return c.json(f, 201);
  });

  // ---------------------------------------------------------------- gallery (public reads)
  /** Published outputs: `sort=top` ranks a contest week by holder votes, `sort=new` is newest first. */
  app.get("/v1/gallery", async (c) => {
    const sort = c.req.query("sort") === "new" ? "new" : "top";
    const limit = Number(c.req.query("limit") ?? 24);
    const cursor = c.req.query("cursor") ?? "";
    const weekQ = c.req.query("week");
    const week = weekQ == null ? undefined : Number(weekQ);
    if (week !== undefined && !(Number.isSafeInteger(week) && week >= 0 && week < 1_000_000)) throw new JobError(400, "bad week");
    let before: { us: bigint; id: string } | null = null;
    if (sort === "new" && cursor) {
      const [us, id] = cursor.split("~");
      if (!us || !/^\d{1,17}$/.test(us) || !id || !validJobId(id)) throw new JobError(400, "bad cursor");
      before = { us: BigInt(us), id };
    }
    const offset = sort === "top" && cursor ? Number(cursor) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new JobError(400, "bad cursor");
    const h = c.req.header("authorization");
    const viewer = h?.startsWith("Bearer ") ? await authenticate(db, h.slice(7)) : null;
    return c.json(await listGallery(ctx, { sort, week, offset, before, limit: Number.isFinite(limit) ? limit : 24 }, viewer?.user.id ?? null));
  });

  /** The file of a visible gallery entry: public and cacheable for a short while (a hidden entry stops at once at the origin). */
  app.get("/v1/gallery/:jobId/file", async (c) => {
    const jobId = c.req.param("jobId");
    if (!validJobId(jobId)) return c.json({ error: "not found" }, 404);
    const f = await galleryFile(ctx, jobId);
    const st = f ? await stat(f.path).catch(() => null) : null;
    if (!f || !st?.isFile()) return c.json({ error: "not found" }, 404);
    return fileResponse(f.path, st.size, c.req.header("range"), {
      "content-type": contentTypeOf(f.name),
      "cache-control": "public, max-age=300",
      "x-content-type-options": "nosniff",
      "content-disposition": `inline; filename="${f.name}"`,
    });
  });

  /** This week's contest: dates, prizes, leaders, and the winners of past weeks. */
  app.get("/v1/contest", async (c) => c.json(await contestView(ctx)));

  /** The GPU catalogue with list prices, also while rental is closed (for the website). */
  app.get("/v1/gpus", (c) =>
    c.json({
      open: Boolean(ctx.pods),
      gpus: POD_GPUS.map((g) => ({ id: g.id, title: g.title, vramGb: g.vramGb, class: g.class, priceUsdHr: g.priceHr.toFixed(2) })),
    }),
  );

  /** GPU rental: every GPU with our price, whether it can start now, and the hours left in its budget. */
  app.get("/v1/capacity", async (c) => {
    if (!ctx.pods) return c.json({ error: "GPU rental is not open yet" }, 404);
    return c.json({ gpus: await capacity(ctx as PodCtx), images: Object.keys(POD_IMAGES) });
  });

  /** Stake credit: today's budget and what a million staked tokens receive per day. */
  app.get("/v1/yield", async (c) => {
    const y = await latestYield(db);
    return c.json({
      staking: cfg.STAKING_ADDRESS ?? null,
      revenueShareBps: cfg.YIELD_REVENUE_BPS,
      capDays: cfg.YIELD_CAP_DAYS,
      latest: y && {
        day: new Date(y.day * 86_400_000).toISOString().slice(0, 10),
        budgetUsd: usd(y.budgetMicro),
        stakers: y.stakers,
        totalStakedTokens: (y.totalStaked / 10n ** 18n).toString(),
        usdPerMillionTokensPerDay: usd(y.microPerMillionTokens),
      },
    });
  });

  /** Earn: a wallet's HYPE allocation, what it has claimed and the proof to claim the rest. */
  app.get("/v1/earn/:wallet", async (c) => {
    const w = c.req.param("wallet");
    if (!/^0x[0-9a-fA-F]{40}$/.test(w)) return c.json({ error: "bad address" }, 400);
    if (!ctx.earnStatus) return c.json({ error: "earn is not live yet" }, 404);
    const s = await ctx.earnStatus(w);
    return s ? c.json(s) : c.json({ error: "earn is not live yet" }, 404);
  });

  // ---------------------------------------------------------------- authenticated
  const authed = new Hono<Env>();
  const allow = rateLimiter();
  const requireAuth = async (c: Context<Env>, next: () => Promise<void>) => {
    const h = c.req.header("authorization");
    const who = await authenticate(db, h?.startsWith("Bearer ") ? h.slice(7) : undefined);
    if (!who) return c.json({ error: "unauthorized" }, 401);
    const t = await ctx.tierOf(who.user.wallet);
    if (!allow(who.user.id, t.perks.requestsPerMinute)) {
      c.header("retry-after", "60");
      return c.json({ error: `rate limit: ${t.perks.requestsPerMinute} requests per minute on the ${t.perks.title} tier` }, 429);
    }
    c.set("who", who);
    await next();
  };
  authed.use("*", requireAuth);

  const sessionOnly = (c: Context<Env>) => {
    if (c.get("who").apiKeyId != null) throw new JobError(403, "use a wallet session for this");
  };

  const account = async (who: Principal) => {
    const b = await getBalance(db, who.user.id);
    const t = await ctx.tierOf(who.user.wallet);
    return {
      wallet: who.user.wallet,
      balanceUsd: usd(b.totalMicro),
      tokenBackedUsd: usd(b.tokenMicro),
      gpuYieldUsd: usd(b.yieldMicro),
      bonusUsd: usd(b.promoMicro),
      stakedTokens: ((await stakedOf(db, who.user.wallet)) / 10n ** 18n).toString(),
      tier: tierView(t),
      deposit: { contract: cfg.CREDITS_ADDRESS ?? null, account: who.user.depositTag, chainId: cfg.CHAIN_ID },
      admin: isAdmin(cfg, who.user.wallet),
    };
  };

  authed.get("/me", async (c) => c.json(await account(c.get("who"))));

  authed.post("/keys", async (c) => {
    sessionOnly(c);
    const body = (await jsonObject(c)) as { label?: unknown; dailyCapUsd?: unknown };
    const d = body.dailyCapUsd;
    if (d != null && !(typeof d === "number" && Number.isFinite(d) && d >= 0 && d <= 1_000_000)) throw new JobError(400, "dailyCapUsd must be a number from 0 to 1000000");
    const cap = typeof d === "number" ? BigInt(Math.round(d * 1e6)) : null;
    const k = await createApiKey(db, c.get("who").user.id, String(body.label ?? "").slice(0, 64), cap);
    return c.json({ id: k.id, key: k.key, note: "Shown once. Store it now." }, 201);
  });

  authed.get("/keys", async (c) => {
    sessionOnly(c);
    const { rows } = await db.query(
      `SELECT id, prefix, label, daily_cap_micro, revoked_at FROM api_keys WHERE user_id = $1 ORDER BY id`,
      [c.get("who").user.id],
    );
    return c.json({
      keys: rows.map((r) => ({
        id: Number(r.id),
        prefix: r.prefix,
        label: r.label,
        dailyCapUsd: r.daily_cap_micro == null ? null : usd(String(r.daily_cap_micro)),
        revoked: r.revoked_at != null,
      })),
    });
  });

  authed.delete("/keys/:id", async (c) => {
    sessionOnly(c);
    const id = Number(c.req.param("id"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new JobError(400, "bad key id");
    await db.query(`UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, [id, c.get("who").user.id]);
    return c.body(null, 204);
  });

  // Sign-out ends the session on the server too, so a copied token stops working at once.
  authed.post("/auth/logout", async (c) => {
    sessionOnly(c);
    const token = c.req.header("authorization")!.slice(7);
    await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [sha256(token)]);
    return c.body(null, 204);
  });

  /** Ends every session of this wallet, on every device (API keys are revoked separately). */
  authed.post("/auth/logout-all", async (c) => {
    sessionOnly(c);
    const { rows } = await db.query(`DELETE FROM sessions WHERE user_id = $1 RETURNING user_id`, [c.get("who").user.id]);
    return c.json({ ended: rows.length });
  });

  authed.post("/generate", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { model?: string; input?: unknown; useFree?: boolean } | null;
    if (!body?.model) throw new JobError(400, "model required");
    const job = await createJob(ctx, c.get("who"), body.model, body.input, body.useFree !== false);
    return c.json(job, 202);
  });

  authed.get("/jobs", async (c) => c.json({ jobs: await listJobs(ctx, c.get("who").user.id, Number(c.req.query("limit") ?? 50)) }));

  /** Receipt of one of the caller's jobs: the leaf holds their wallet, so it is not public. */
  authed.get("/receipts/job/:id", async (c) => {
    const p = await receiptProof(db, c.req.param("id"), c.get("who").user.id);
    return p ? c.json(p) : c.json({ error: "not found" }, 404);
  });

  authed.get("/jobs/:id", async (c) => {
    const j = await pollJob(ctx, c.req.param("id"), c.get("who").user.id);
    return j ? c.json(j) : c.json({ error: "not found" }, 404);
  });

  // ---------------------------------------------------------------- characters
  // Reading and using a character works with an API key; making, feeding, training and deleting
  // one needs the wallet session (the owner confirms the pictures are theirs to use).
  authed.get("/characters", async (c) => c.json({ characters: await listCharacters(ctx, c.get("who").user.id), trainPriceUsd: trainPriceUsd() }));
  authed.get("/characters/:id", async (c) => c.json(await getCharacter(ctx, c.get("who").user.id, c.req.param("id"))));
  authed.post("/characters", async (c) => {
    sessionOnly(c);
    const body = await jsonObject(c);
    if (body.consent !== true) throw new JobError(400, "confirm that you may use these pictures (consent: true)");
    return c.json(await createCharacter(ctx, c.get("who"), body), 201);
  });
  // ten pictures of MAX_IMAGE_BYTES plus the multipart framing
  const imagesLimit = bodyLimit({ maxSize: MAX_IMAGES_PER_UPLOAD * MAX_IMAGE_BYTES + 1024 * 1024, onError: (c) => c.json({ error: `send at most ${MAX_IMAGES_PER_UPLOAD} pictures of ${MAX_IMAGE_BYTES / 1024 / 1024} MB at a time` }, 413) });
  authed.post("/characters/:id/images", imagesLimit, async (c) => {
    sessionOnly(c);
    const form = await c.req.parseBody({ all: true }).catch(() => null);
    if (!form) throw new JobError(400, "send the pictures as multipart/form-data, field 'images'");
    const raw = form.images;
    const list = (Array.isArray(raw) ? raw : raw == null ? [] : [raw]).filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f);
    const files = await Promise.all(list.map(async (f) => Buffer.from(await f.arrayBuffer())));
    return c.json(await addImages(ctx, c.get("who"), c.req.param("id"), files), 201);
  });
  authed.delete("/characters/:id/images/:name", async (c) => {
    sessionOnly(c);
    return c.json(await removeImage(ctx, c.get("who"), c.req.param("id"), c.req.param("name")));
  });
  authed.post("/characters/:id/train", async (c) => {
    sessionOnly(c);
    return c.json(await startTraining(ctx, c.get("who"), c.req.param("id")), 202);
  });
  authed.delete("/characters/:id", async (c) => {
    sessionOnly(c);
    await deleteCharacter(ctx, c.get("who"), c.req.param("id"));
    return c.body(null, 204);
  });

  // ---------------------------------------------------------------- gallery (signed in)
  const entryId = (c: Context<Env>) => {
    const id = c.req.param("id") ?? "";
    if (!validJobId(id)) throw new JobError(404, "entry not found");
    return id;
  };
  const adminOnly = (c: Context<Env>) => {
    sessionOnly(c);
    if (!isAdmin(cfg, c.get("who").user.wallet)) throw new JobError(403, "moderators only");
  };

  authed.get("/gallery/mine", async (c) => c.json({ entries: await myEntries(ctx, c.get("who").user.id) }));

  authed.get("/gallery/review", async (c) => {
    adminOnly(c);
    return c.json({ entries: await reviewQueue(ctx) });
  });

  authed.post("/gallery/:id", async (c) => {
    sessionOnly(c);
    const body = await jsonObject(c);
    return c.json(await publish(ctx, c.get("who"), entryId(c), body.showPrompt !== false), 201);
  });

  authed.delete("/gallery/:id", async (c) => {
    sessionOnly(c);
    await unpublish(db, c.get("who"), entryId(c));
    return c.body(null, 204);
  });

  authed.post("/gallery/:id/like", async (c) => {
    sessionOnly(c);
    return c.json(await like(ctx, c.get("who"), entryId(c), true));
  });

  authed.delete("/gallery/:id/like", async (c) => {
    sessionOnly(c);
    return c.json(await like(ctx, c.get("who"), entryId(c), false));
  });

  authed.post("/gallery/:id/report", async (c) => {
    sessionOnly(c);
    const body = await jsonObject(c);
    return c.json(await report(ctx, c.get("who"), entryId(c), typeof body.reason === "string" ? body.reason : ""));
  });

  authed.post("/gallery/:id/moderate", async (c) => {
    adminOnly(c);
    const body = await jsonObject(c);
    if (typeof body.hidden !== "boolean") throw new JobError(400, "hidden must be true or false");
    if (!(await moderate(db, entryId(c), body.hidden))) throw new JobError(404, "entry not found");
    return c.json({ hidden: body.hidden });
  });

  // ---------------------------------------------------------------- GPU rental
  const podsOn = () => {
    if (!ctx.pods) throw new JobError(404, "GPU rental is not open yet");
    return ctx as PodCtx;
  };

  authed.post("/pods", async (c) => {
    const pc = podsOn();
    return c.json(await startPod(pc, c.get("who"), await jsonObject(c)), 201);
  });

  authed.get("/pods", async (c) => {
    const pc = podsOn();
    const { rows } = await db.query(`SELECT * FROM pods WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`, [c.get("who").user.id]);
    const out = [];
    for (const r of rows) out.push(await podView(pc, r as unknown as PodRow));
    return c.json({ pods: out });
  });

  authed.get("/pods/:id", async (c) => {
    const pc = podsOn();
    const r = await podRow(db, c.req.param("id"), c.get("who").user.id);
    return r ? c.json(await podView(pc, r)) : c.json({ error: "not found" }, 404);
  });

  authed.delete("/pods/:id", async (c) => {
    const pc = podsOn();
    const r = await podRow(db, c.req.param("id"), c.get("who").user.id);
    if (!r) return c.json({ error: "not found" }, 404);
    if (r.status === "starting" || r.status === "running") await stopPod(pc, r, "stopped by owner");
    return c.json(await podView(pc, (await podRow(db, r.id))!, null));
  });

  app.route("/v1", authed);

  // ---------------------------------------------------------------- x402 (pay per request, no account)
  const rails: Rail[] = opts.x402 ? (Array.isArray(opts.x402) ? opts.x402 : [opts.x402]) : [];
  app.get("/x402", async (c) => {
    if (!rails.length) return c.json({ enabled: false });
    const minGas = BigInt(Math.round(cfg.X402_MIN_RELAYER_HYPE * 1e18));
    const networks = await Promise.all(
      rails.map(async (r) => {
        const gas = await r.relayerGasWei().catch(() => null);
        return {
          network: r.network,
          name: r.label,
          scheme: r.scheme,
          asset: r.asset,
          relayer: r.relayer,
          relayerGasHype: gas == null ? null : (Number(gas) / 1e18).toFixed(4),
          paused: gas == null || gas < minGas,
        };
      }),
    );
    return c.json({ enabled: true, x402Version: X402_VERSION, payTo: cfg.X402_PAY_TO, networks });
  });

  app.post("/x402/generate", async (c) => {
    if (!rails.length) return c.json({ error: "x402 is not enabled" }, 404);
    const body = (await c.req.json().catch(() => null)) as { model?: string; input?: unknown } | null;
    if (!body?.model) throw new JobError(400, "model required");
    const price = priceOf(body.model, body.input); // 400/404 before asking for money
    const accepts = rails.map((r) => requirements(cfg, r, body.model!, price));
    const header = c.req.header("x-payment");
    if (!header) return c.json({ x402Version: X402_VERSION, error: "X-PAYMENT header is required", accepts }, 402);
    try {
      const r = await payAndRun(ctx, rails, header, body.model, body.input);
      c.header("x-payment-response", Buffer.from(JSON.stringify(r.payment)).toString("base64"));
      return c.json({ ...r.job, poll: `${cfg.PUBLIC_ORIGIN}/x402/jobs/${r.job.id}` }, 202);
    } catch (e) {
      if (e instanceof PaymentError) return c.json({ x402Version: X402_VERSION, error: e.message, accepts }, e.status);
      throw e;
    }
  });

  app.get("/x402/jobs/:id", async (c) => {
    const id = c.req.param("id");
    if (!validJobId(id) || !(await isX402Job(ctx, id))) return c.json({ error: "not found" }, 404);
    return c.json(await pollJob(ctx, id));
  });

  // ---------------------------------------------------------------- MCP (Streamable HTTP, stateless)
  const mcp = mcpHandler({ ctx, account, waitMs: opts.mcpWaitMs });
  app.use("/mcp", async (c, next) => {
    // DNS-rebinding guard from the MCP spec: browsers may only call from allowed origins.
    const origin = c.req.header("origin");
    if (origin && !origins.includes(origin)) return c.json({ error: "origin not allowed" }, 403);
    if (c.req.method !== "POST") {
      c.header("allow", "POST");
      return c.json({ error: "use POST with a JSON-RPC message (this server does not stream)" }, 405);
    }
    return next();
  });
  app.post("/mcp", requireAuth, async (c) => {
    const msg = await c.req.json().catch(() => undefined);
    if (msg === undefined) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, 400);
    if (Array.isArray(msg)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batches are not supported" } }, 400);
    const out = await mcp(msg as Parameters<typeof mcp>[0], c.get("who"));
    return out ? c.json(out) : c.body(null, 202);
  });
  return app;
}
