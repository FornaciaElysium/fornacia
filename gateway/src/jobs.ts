import { randomBytes } from "node:crypto";
import type { Config } from "./config.ts";
import { big, type Db } from "./db.ts";
import { type Principal, keySpentToday } from "./auth.ts";
import { returnFree, tryUseFree, unixDay } from "./holders.ts";
import { charge, NO_CHARGE, refundCharge, settle, type Charge } from "./ledger.ts";
import { modelById, specOf, TRAIN_MODEL_ID, type ModelSpec } from "./models.ts";
import { characterInput } from "./characters.ts";
import type { TierStatus } from "./tiers.ts";
import { extractOutput, pruneFiles, signedPath, uploadToken, type StoredFile } from "./files.ts";
import type { GpuProvider } from "./providers/types.ts";

export interface Ctx {
  db: Db;
  cfg: Config;
  provider: GpuProvider;
  /** Holder tier of a wallet (cached in production). */
  tierOf: (wallet: string) => Promise<TierStatus>;
  /** True while the provider's prepaid balance is healthy; free outputs pause otherwise. */
  providerHealthy: () => boolean;
  /** GPU rental provider (absent: pods are off). */
  pods?: import("./providers/pods.ts").PodProvider;
  /** Earn status of a wallet, read from the chain (absent when Earn is not deployed). */
  earnStatus?: (wallet: string) => Promise<Record<string, unknown> | null>;
}

export class JobError extends Error {
  constructor(public status: 400 | 402 | 403 | 404 | 409 | 413 | 429 | 503, message: string) {
    super(message);
  }
}

export interface JobView {
  id: string;
  model: string;
  status: string;
  costMicro: string;
  paidWith: string;
  output: unknown;
  /** Result files with signed, expiring links. */
  files: (StoredFile & { url: string })[];
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

const RUN_TIMEOUT_MS = 30 * 60_000;
/** A job still 'queued' without a provider reference this long was never submitted (crash, restart). */
const SUBMIT_TIMEOUT_MS = 10 * 60_000;
/**
 * Failed jobs are refunded, so bad inputs (an unreachable or slow URL, a file that is not an image)
 * would let someone start GPU workers for free. Workers mark those failures "input: ..."; past this
 * many in an hour the user waits before starting more.
 */
export const INPUT_FAILS_PER_HOUR = 5;

/**
 * The price of one output, checked: a price function that returns zero, a negative amount or no
 * bigint at all (a pricing bug) must never let a job run for free.
 */
export function priceFor(spec: ModelSpec, input: Record<string, unknown>): bigint {
  const p = spec.priceMicro(input);
  if (typeof p !== "bigint" || p <= 0n) throw new JobError(503, `${spec.title} has no valid price right now`);
  return p;
}

export async function createJob(
  ctx: Ctx,
  who: Principal,
  modelId: string,
  rawInput: unknown,
  wantFree = true,
  /** Internal models (character training) are only reachable with this, never by model id alone. */
  internal?: { spec: ModelSpec },
): Promise<JobView> {
  const spec = internal ? internal.spec : modelById.get(modelId);
  if (!spec || spec.id !== modelId) throw new JobError(404, `unknown model ${modelId}`);
  // Refuse before any charge, so nobody is billed and refunded for a model that cannot run yet.
  if (ctx.provider.supports && !ctx.provider.supports(modelId)) throw new JobError(503, `${spec.title} is not available yet`);
  const parsed = spec.input.safeParse(rawInput ?? {});
  if (!parsed.success) throw new JobError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const input = parsed.data;
  const price = priceFor(spec, input);
  const id = "0x" + randomBytes(32).toString("hex");
  // What the worker gets: a character becomes its LoRA link and trigger word (checked before any charge).
  const workerInput = input.character != null ? await characterInput(ctx, who.user.id, input) : input;

  const fails = await ctx.db.query(
    `SELECT COUNT(*) AS n FROM jobs
      WHERE user_id = $1 AND status = 'failed' AND error LIKE 'input:%' AND finished_at > now() - interval '1 hour'`,
    [who.user.id],
  );
  if (Number(fails.rows[0]?.n ?? 0) >= INPUT_FAILS_PER_HOUR) {
    throw new JobError(429, `${INPUT_FAILS_PER_HOUR} jobs failed on bad input in the last hour; check the input URLs and try again later`);
  }

  const status = await ctx.tierOf(who.user.wallet);
  if (spec.earlyAccessUntil && Date.now() < Date.parse(spec.earlyAccessUntil) && !status.perks.earlyAccess) {
    throw new JobError(403, `${spec.title} is in early access for Pro and Elite holders until ${spec.earlyAccessUntil}`);
  }
  const tryFree = wantFree && spec.freeEligible && ctx.providerHealthy() && status.perks.freeDailyMicro > 0n;

  await ctx.db.tx(async (q) => {
    // Serialise this user's job creation so the concurrency limit cannot be raced.
    await q.query(`SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE`, [who.user.id]);
    // A character training (up to an hour) has its own limit of one, and does not hold a slot
    // the user needs for ordinary outputs meanwhile.
    const training = spec.id === TRAIN_MODEL_ID;
    const open = await q.query(
      `SELECT COUNT(*) AS n FROM jobs WHERE user_id = $1 AND status IN ('queued','running') AND (model = $2) = $3`,
      [who.user.id, TRAIN_MODEL_ID, training],
    );
    if (training && Number(open.rows[0]?.n ?? 0) >= 1) throw new JobError(429, "one character trains at a time; wait for the current one");
    if (!training && Number(open.rows[0]?.n ?? 0) >= status.perks.concurrentJobs) {
      throw new JobError(429, `${status.perks.title} tier runs at most ${status.perks.concurrentJobs} job(s) at once`);
    }

    let paidWith: "free" | "credits" = "credits";
    let c: Charge = NO_CHARGE;
    if (tryFree && (await tryUseFree(q, ctx.cfg, who.user.id, price, status.perks.freeDailyMicro))) {
      paidWith = "free";
    } else {
      if (who.apiKeyId != null && who.dailyCapMicro != null) {
        const spent = await keySpentToday(q, who.apiKeyId);
        if (spent + price > who.dailyCapMicro) throw new JobError(429, "API key daily spend cap reached");
      }
      c = await charge(q, who.user.id, `job:${id}`, price);
    }
    await q.query(
      `INSERT INTO jobs (id, user_id, api_key_id, model, input, status, cost_micro, paid_with, token_micro, burn_units, yield_micro, promo_micro, provider)
       VALUES ($1,$2,$3,$4,$5,'queued',$6,$7,$8,$9,$10,$11,$12)`,
      [
        id, who.user.id, who.apiKeyId, modelId, JSON.stringify(input), price.toString(), paidWith,
        c.tokenMicro.toString(), c.burnUnits.toString(), c.yieldMicro.toString(), c.promoMicro.toString(), ctx.provider.name,
      ],
    );
  });

  let ref: string;
  try {
    ref = await ctx.provider.submit(modelId, workerInput, {
      jobId: id,
      upload: { url: `${ctx.cfg.PUBLIC_ORIGIN}/v1/upload/${id}`, token: uploadToken(ctx.cfg, id) },
    });
  } catch (e) {
    // The provider's own error text (status, body, endpoint) stays in the log, not in the job.
    console.error(`[jobs] submit ${id.slice(0, 10)}:`, (e as Error).message);
    await failJob(ctx, id, "submit failed: the GPU provider did not accept the job");
    return (await pollJob(ctx, id))!;
  }
  // Only a job that is still queued starts running: one failed meanwhile (and refunded) must not
  // come back to life and deliver an output as well.
  const started = await ctx.db.query(
    `UPDATE jobs SET provider_ref = $2, status = 'running' WHERE id = $1 AND status = 'queued' RETURNING id`,
    [id, ref],
  );
  if (!started.rows.length) await ctx.provider.cancel(ref).catch(() => {});
  return (await pollJob(ctx, id))!;
}

/** Refresh one job from the provider and settle it if finished. */
export async function pollJob(ctx: Ctx, id: string, userId?: number): Promise<JobView | null> {
  const { rows } = await ctx.db.query(`SELECT * FROM jobs WHERE id = $1`, [id]);
  const j = rows[0];
  if (!j || (userId != null && Number(j.user_id) !== userId)) return null;

  if (j.status === "queued" && !j.provider_ref && Date.now() - new Date(String(j.created_at)).getTime() > SUBMIT_TIMEOUT_MS) {
    await failJob(ctx, id, "not submitted");
  } else if (j.status === "running" && j.provider_ref) {
    const runTimeout = specOf(String(j.model))?.runTimeoutMs ?? RUN_TIMEOUT_MS;
    const s = await ctx.provider.status(String(j.provider_ref)).catch(() => null);
    if (s?.state === "done") {
      // big base64 fields go to disk; the row keeps only metadata and file names
      let stored: Awaited<ReturnType<typeof extractOutput>>;
      try {
        stored = await extractOutput(ctx.cfg, id, s.output);
      } catch (e) {
        // e.g. a full disk: retried on the next poll, but a job must not stay open (and hold the
        // user's concurrency slot) forever, so past the run timeout it fails and is refunded.
        if (Date.now() - new Date(String(j.created_at)).getTime() <= runTimeout) throw e;
        console.error(`[jobs] store output ${id.slice(0, 10)}:`, (e as Error).message);
        await failJob(ctx, id, "could not store the output");
        return view(ctx, (await ctx.db.query(`SELECT * FROM jobs WHERE id = $1`, [id])).rows[0]!);
      }
      const { meta, files } = stored;
      await ctx.db.tx(async (q) => {
        const upd = await q.query(
          `UPDATE jobs SET status='done', output=$2, finished_at=now() WHERE id=$1 AND status='running' RETURNING id`,
          [id, JSON.stringify({ ...meta, files })],
        );
        if (upd.rows.length && j.paid_with === "credits") await settle(q, Number(j.user_id), `job:${id}`, big(j.burn_units));
      });
    } else if (s?.state === "failed") {
      await failJob(ctx, id, s.error ?? "failed");
    } else if (Date.now() - new Date(String(j.created_at)).getTime() > runTimeout) {
      await ctx.provider.cancel(String(j.provider_ref)).catch(() => {});
      await failJob(ctx, id, "timed out");
    }
  }
  return view(ctx, (await ctx.db.query(`SELECT * FROM jobs WHERE id = $1`, [id])).rows[0]!);
}

/** Mark failed and give back whatever paid for it. Idempotent. */
async function failJob(ctx: Ctx, id: string, error: string) {
  await ctx.db.tx(async (q) => {
    const { rows } = await q.query(
      `UPDATE jobs SET status='failed', error=$2, finished_at=now() WHERE id=$1 AND status IN ('queued','running') RETURNING *`,
      [id, error.slice(0, 500)],
    );
    const j = rows[0];
    if (!j) return;
    if (j.paid_with === "credits") {
      await refundCharge(q, Number(j.user_id), `job:${id}`, big(j.cost_micro), {
        yieldMicro: big(j.yield_micro),
        promoMicro: big(j.promo_micro),
        tokenMicro: big(j.token_micro),
        burnUnits: big(j.burn_units),
      });
    } else {
      await returnFree(q, Number(j.user_id), big(j.cost_micro), unixDay(new Date(String(j.created_at))));
    }
  });
}

export async function pollOpenJobs(ctx: Ctx, limit = 100): Promise<number> {
  // Least recently checked first, so a backlog cannot starve newer jobs.
  const { rows } = await ctx.db.query(
    `SELECT id FROM jobs WHERE status IN ('queued','running') ORDER BY polled_at NULLS FIRST, created_at LIMIT $1`,
    [limit],
  );
  for (const r of rows) {
    try {
      await ctx.db.query(`UPDATE jobs SET polled_at = now() WHERE id = $1`, [r.id]);
      await pollJob(ctx, String(r.id));
    } catch (e) {
      console.error(`[jobs] poll ${String(r.id).slice(0, 10)}:`, (e as Error).message); // one bad job must not stop the others
    }
  }
  return rows.length;
}

export async function listJobs(ctx: Ctx, userId: number, limit = 50): Promise<JobView[]> {
  const n = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), 200) : 50;
  const { rows } = await ctx.db.query(`SELECT * FROM jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [userId, n]);
  return rows.map((r) => view(ctx, r));
}

/**
 * Retention: drop result files of jobs that finished more than FILE_RETENTION_DAYS ago (and any
 * folder whose job does not exist), and mark those outputs `expired` so no dead links are served.
 */
export async function expireOutputs(ctx: Ctx, nowSec = Math.floor(Date.now() / 1000)): Promise<{ marked: number; removed: number }> {
  const cutoff = new Date((nowSec - ctx.cfg.FILE_RETENTION_DAYS * 86_400) * 1000).toISOString();
  // gallery entries keep their files until they are taken out or a moderator hides them for good
  // (an entry hidden by reports alone waits for review with its file intact); a character keeps
  // its LoRA for as long as it exists
  const KEPT = `(EXISTS (SELECT 1 FROM gallery g WHERE g.job_id = jobs.id AND NOT (g.hidden AND g.reviewed))
              OR EXISTS (SELECT 1 FROM characters ch WHERE ch.job_id = jobs.id AND ch.deleted_at IS NULL))`;
  const marked = await ctx.db.query(
    `UPDATE jobs SET output = (output - 'files') || '{"expired":true}'::jsonb
      WHERE finished_at < $1 AND output IS NOT NULL AND output ? 'files' AND NOT ${KEPT} RETURNING id`,
    [cutoff],
  );
  const removed = await pruneFiles(ctx.cfg, async (jobId) => {
    const { rows } = await ctx.db.query(`SELECT finished_at, ${KEPT} AS shown FROM jobs WHERE id = $1`, [jobId]);
    const row = rows[0];
    if (!row) return true; // orphan folder
    if (row.shown) return false;
    const f = row.finished_at;
    return f != null && new Date(String(f)).getTime() < Date.parse(cutoff);
  });
  return { marked: marked.rows.length, removed };
}

function view(ctx: Ctx, j: Record<string, unknown>): JobView {
  const iso = (v: unknown) => (v == null ? null : new Date(String(v)).toISOString());
  const raw = typeof j.output === "string" ? JSON.parse(j.output) : (j.output ?? null);
  let output: unknown = raw;
  let files: JobView["files"] = [];
  if (raw && typeof raw === "object" && Array.isArray((raw as { files?: unknown }).files)) {
    const { files: f, ...rest } = raw as { files: StoredFile[] };
    output = rest;
    files = f.map((x) => ({ ...x, url: ctx.cfg.PUBLIC_ORIGIN + signedPath(ctx.cfg, String(j.id), x.name) }));
  }
  return {
    id: String(j.id),
    model: String(j.model),
    status: String(j.status),
    costMicro: String(j.cost_micro),
    paidWith: String(j.paid_with),
    output,
    files,
    error: (j.error as string) ?? null,
    createdAt: iso(j.created_at)!,
    finishedAt: iso(j.finished_at),
  };
}
