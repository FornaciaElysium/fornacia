import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Principal } from "./auth.ts";
import type { Config } from "./config.ts";
import { jobDir, signedPath, sniff, type StoredFile } from "./files.ts";
import { createJob, JobError, type Ctx } from "./jobs.ts";
import { getBalance } from "./ledger.ts";
import type { Queryable } from "./db.ts";
import { CHARACTER_ID_RE, CLASS_WORD_RE, TRAIN_MODEL_ID, trainSpec } from "./models.ts";

/**
 * Characters: a LoRA trained on a few of the owner's pictures, then used with Z-Image Turbo by
 * putting its id in the input. Only its owner can see or use it.
 *
 * Life of one: a draft takes 5 to 30 pictures (kept under FILES_DIR/datasets/<id>), training is a
 * job of the internal model "character-train" (its folder ends up with lora.safetensors and
 * preview.jpg), and once training succeeds the pictures are deleted. Deleting a character deletes
 * its pictures and its LoRA at once.
 */

export const MIN_IMAGES = 5;
export const MAX_IMAGES = 30;
/** The app sends pictures shrunk to 1536 px; 4 MB leaves room for a large PNG. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGES_PER_UPLOAD = 10;
/** Characters one account can keep (drafts included). */
export const MAX_CHARACTERS = 20;
/** Of those, how many may hold pictures without a trained result (drafts and failed ones). */
export const MAX_UNTRAINED = 3;
/** Trainings running at once across everyone (the training endpoint has few workers). */
export const TRAIN_SLOTS = 2;
/** A draft nobody trained, or one whose training failed, is removed after this long. */
const DRAFT_DAYS = 7;
/** Dataset links must outlive a training that waits in the queue. */
const DATASET_LINK_SEC = 4 * 3600;
/** Measured on Z-Image Turbo at lr 2e-4: a subject holds at strength 1.0 by 1000 steps. */
const STEPS: Record<Kind, number> = { subject: 1000, style: 1000 };
const LORA = "lora.safetensors";
const PREVIEW = "preview.jpg";
const IMAGE_NAME_RE = /^[0-9]{2}\.(jpg|png|webp)$/;
const IMAGE_TYPES = new Set(["jpg", "png", "webp"]);

type Kind = "subject" | "style";
export type CharacterStatus = "draft" | "training" | "ready" | "failed";

export interface CharacterView {
  id: string;
  name: string;
  kind: Kind;
  trigger: string;
  /** What a subject is ("woman", "copper robot"), written after the trigger; null for a style. */
  classWord: string | null;
  status: CharacterStatus;
  /** The training pictures while they are kept (signed links), oldest first. */
  images: { name: string; url: string }[];
  imageCount: number;
  previewUrl: string | null;
  error: string | null;
  trainingJob: string | null;
  createdAt: string;
  trainedAt: string | null;
}

export const validCharacterId = (id: string) => CHARACTER_ID_RE.test(id);
export const datasetDir = (cfg: Config, id: string) => join(cfg.FILES_DIR, "datasets", id);

const hmac = (cfg: Config, msg: string) => createHmac("sha256", cfg.FILE_SECRET).update(msg).digest("base64url");

export function datasetPath(cfg: Config, id: string, name: string, nowSec = Math.floor(Date.now() / 1000), ttl = DATASET_LINK_SEC): string {
  const exp = nowSec + ttl;
  return `/v1/datasets/${id}/${name}?exp=${exp}&sig=${hmac(cfg, `dataset:${id}/${name}:${exp}`)}`;
}

export function checkDatasetSignature(cfg: Config, id: string, name: string, exp: string, sig: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const e = Number(exp);
  if (!validCharacterId(id) || !IMAGE_NAME_RE.test(name) || !Number.isInteger(e) || e < nowSec) return false;
  const want = Buffer.from(hmac(cfg, `dataset:${id}/${name}:${e}`));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

/** A rare word the base model does not know, so the LoRA can own it. */
function newTrigger(): string {
  const consonants = "bcdfghjklmnprstvz";
  const vowels = "aeiou";
  const b = randomBytes(8);
  let s = "";
  for (let i = 0; i < 6; i++) s += i % 2 === 0 ? consonants[b[i]! % consonants.length] : vowels[b[i]! % vowels.length];
  return s + String(b[6]! % 10) + String(b[7]! % 10);
}

async function datasetNames(cfg: Config, id: string): Promise<string[]> {
  try {
    return (await readdir(datasetDir(cfg, id))).filter((n) => IMAGE_NAME_RE.test(n)).sort();
  } catch {
    return [];
  }
}

const parse = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as { files?: StoredFile[] } | null;
const hasFile = (output: unknown, name: string) => Boolean(parse(output)?.files?.some((f) => f.name === name));

function statusOf(r: Record<string, unknown>): CharacterStatus {
  if (r.job_id == null) return "draft";
  const s = String(r.job_status ?? "");
  if (s === "queued" || s === "running") return "training";
  if (s === "done" && hasFile(r.job_output, LORA)) return "ready";
  return "failed";
}

const SELECT = `SELECT c.*, j.status AS job_status, j.output AS job_output, j.error AS job_error, j.finished_at AS job_finished
                  FROM characters c LEFT JOIN jobs j ON j.id = c.job_id`;

async function view(cfg: Config, r: Record<string, unknown>): Promise<CharacterView> {
  const id = String(r.id);
  const status = statusOf(r);
  const names = status === "ready" ? [] : await datasetNames(cfg, id);
  const iso = (v: unknown) => (v == null ? null : new Date(String(v)).toISOString());
  return {
    id,
    name: String(r.name),
    kind: String(r.kind) as Kind,
    trigger: String(r.trigger),
    classWord: r.class_word == null ? null : String(r.class_word),
    status,
    images: names.map((n) => ({ name: n, url: cfg.PUBLIC_ORIGIN + datasetPath(cfg, id, n) })),
    imageCount: status === "ready" ? Number(r.images) : names.length,
    previewUrl: r.job_id != null && hasFile(r.job_output, PREVIEW) ? cfg.PUBLIC_ORIGIN + signedPath(cfg, String(r.job_id), PREVIEW) : null,
    // the worker's reason, never the provider's internals (those stay in the job's own error)
    error: status === "failed" ? publicTrainError(r.job_error, r.job_status) : null,
    trainingJob: r.job_id == null ? null : String(r.job_id),
    createdAt: iso(r.created_at)!,
    trainedAt: status === "ready" ? iso(r.job_finished) : null,
  };
}

function publicTrainError(e: unknown, jobStatus: unknown): string {
  if (jobStatus === "done") return "training finished without a usable result; train it again";
  const s = String(e ?? "");
  if (s.startsWith("input:")) return s.slice(6).trim().slice(0, 200);
  if (s === "timed out") return "training took too long and was stopped; the price was refunded";
  return "training failed; the price was refunded. Try again, or with other pictures";
}

async function owned(ctx: Ctx, userId: number, id: string, lock = false): Promise<Record<string, unknown>> {
  if (!validCharacterId(id)) throw new JobError(404, "character not found");
  const { rows } = await ctx.db.query(`${SELECT} WHERE c.id = $1 AND c.user_id = $2 AND c.deleted_at IS NULL${lock ? " FOR UPDATE OF c" : ""}`, [id, userId]);
  if (!rows[0]) throw new JobError(404, "character not found");
  return rows[0];
}

export async function createCharacter(ctx: Ctx, who: Principal, body: { name?: unknown; kind?: unknown; classWord?: unknown }): Promise<CharacterView> {
  const name = typeof body.name === "string" ? body.name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  if (name.length < 1 || name.length > 40) throw new JobError(400, "name must be 1 to 40 characters");
  const kind = body.kind === "style" ? "style" : body.kind === "subject" || body.kind == null ? "subject" : null;
  if (!kind) throw new JobError(400, "kind must be subject or style");
  // A subject needs a plain word for what it is: the trigger alone is too weak against a busy prompt.
  let classWord: string | null = null;
  if (kind === "subject") {
    classWord = typeof body.classWord === "string" ? body.classWord.trim().toLowerCase().replace(/\s+/g, " ") : "";
    if (!CLASS_WORD_RE.test(classWord)) throw new JobError(400, "classWord: say what it is in a word or three, like woman, dog or copper robot (letters only)");
  }
  const id = "ch_" + randomBytes(12).toString("hex");
  await ctx.db.tx(async (q) => {
    await q.query(`SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE`, [who.user.id]);
    await mustAffordTraining(q, who.user.id);
    const { rows } = await q.query(`${SELECT} WHERE c.user_id = $1 AND c.deleted_at IS NULL`, [who.user.id]);
    if (rows.length >= MAX_CHARACTERS) throw new JobError(409, `at most ${MAX_CHARACTERS} characters per account; delete one first`);
    if (rows.filter((r) => statusOf(r) !== "ready").length >= MAX_UNTRAINED) {
      throw new JobError(409, `at most ${MAX_UNTRAINED} untrained characters at a time; train or delete one first`);
    }
    await q.query(`INSERT INTO characters (id, user_id, name, kind, trigger, class_word) VALUES ($1,$2,$3,$4,$5,$6)`, [
      id, who.user.id, name, kind, newTrigger(), classWord,
    ]);
  });
  return view(ctx.cfg, await owned(ctx, who.user.id, id));
}

/** Pictures are stored only for accounts that can pay to train them. */
async function mustAffordTraining(q: Queryable, userId: number) {
  if ((await getBalance(q, userId)).totalMicro < trainSpec.priceMicro({})) {
    throw new JobError(402, `training costs $${trainPriceUsd()}; add credits first`);
  }
}

/** Training reads the picture list while it starts: no changes in that minute. */
function notStarting(r: Record<string, unknown>) {
  if (r.train_claim != null && Date.now() - new Date(String(r.train_claim)).getTime() < 60_000) {
    throw new JobError(409, "training is starting; pictures can no longer change");
  }
}

export async function listCharacters(ctx: Ctx, userId: number): Promise<CharacterView[]> {
  const { rows } = await ctx.db.query(`${SELECT} WHERE c.user_id = $1 AND c.deleted_at IS NULL ORDER BY c.created_at DESC`, [userId]);
  return Promise.all(rows.map((r) => view(ctx.cfg, r)));
}

export async function getCharacter(ctx: Ctx, userId: number, id: string): Promise<CharacterView> {
  return view(ctx.cfg, await owned(ctx, userId, id));
}

/** Add pictures to a draft (or to one whose training failed). */
export async function addImages(ctx: Ctx, who: Principal, id: string, files: Buffer[]): Promise<CharacterView> {
  if (files.length < 1 || files.length > MAX_IMAGES_PER_UPLOAD) throw new JobError(400, `send 1 to ${MAX_IMAGES_PER_UPLOAD} pictures at a time`);
  const typed = files.map((data, i) => {
    if (data.length > MAX_IMAGE_BYTES) throw new JobError(413, `picture ${i + 1} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
    const { ext } = sniff(data);
    if (!IMAGE_TYPES.has(ext)) throw new JobError(400, `picture ${i + 1} is not a JPEG, PNG or WebP image`);
    return { data, ext };
  });
  await ctx.db.tx(async (q) => {
    // one upload at a time per character, so two cannot pick the same numbers or pass the limit together
    const { rows } = await q.query(`${SELECT} WHERE c.id = $1 AND c.user_id = $2 AND c.deleted_at IS NULL FOR UPDATE OF c`, [id, who.user.id]);
    const r = rows[0];
    if (!r || !validCharacterId(id)) throw new JobError(404, "character not found");
    const st = statusOf(r);
    if (st === "training" || st === "ready") throw new JobError(409, "pictures can only change before training");
    notStarting(r);
    await mustAffordTraining(q, who.user.id);
    const names = await datasetNames(ctx.cfg, id);
    if (names.length + typed.length > MAX_IMAGES) throw new JobError(400, `at most ${MAX_IMAGES} pictures per character`);
    let next = names.length ? Number(names[names.length - 1]!.slice(0, 2)) + 1 : 0;
    if (next + typed.length > 100) throw new JobError(400, "too many uploads for this character; delete it and start again");
    const dir = datasetDir(ctx.cfg, id);
    await mkdir(dir, { recursive: true });
    for (const f of typed) await writeFile(join(dir, `${String(next++).padStart(2, "0")}.${f.ext}`), f.data);
    await q.query(`UPDATE characters SET images = $2 WHERE id = $1`, [id, names.length + typed.length]);
  });
  return getCharacter(ctx, who.user.id, id);
}

export async function removeImage(ctx: Ctx, who: Principal, id: string, name: string): Promise<CharacterView> {
  if (!IMAGE_NAME_RE.test(name)) throw new JobError(404, "picture not found");
  await ctx.db.tx(async (q) => {
    const { rows } = await q.query(`${SELECT} WHERE c.id = $1 AND c.user_id = $2 AND c.deleted_at IS NULL FOR UPDATE OF c`, [id, who.user.id]);
    const r = rows[0];
    if (!r || !validCharacterId(id)) throw new JobError(404, "character not found");
    const st = statusOf(r);
    if (st === "training" || st === "ready") throw new JobError(409, "pictures can only change before training");
    notStarting(r);
    await rm(join(datasetDir(ctx.cfg, id), name), { force: true });
    await q.query(`UPDATE characters SET images = $2 WHERE id = $1`, [id, (await datasetNames(ctx.cfg, id)).length]);
  });
  return getCharacter(ctx, who.user.id, id);
}

/** Start (or, after a failure, restart) training. Charged like any job and refunded if it fails. */
export async function startTraining(ctx: Ctx, who: Principal, id: string): Promise<CharacterView> {
  // Claim the character for a minute so two clicks cannot start two trainings.
  if (!validCharacterId(id)) throw new JobError(404, "character not found");
  const claim = await ctx.db.query(
    `UPDATE characters SET train_claim = now()
      WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND (train_claim IS NULL OR train_claim < now() - interval '1 minute')
      RETURNING id`,
    [id, who.user.id],
  );
  if (!claim.rows.length) {
    await owned(ctx, who.user.id, id); // 404 if it is not theirs
    throw new JobError(409, "training is already starting");
  }
  try {
    const r = await owned(ctx, who.user.id, id);
    const st = statusOf(r);
    if (st === "training") throw new JobError(409, "this character is already training");
    if (st === "ready") throw new JobError(409, "this character is already trained");
    const names = await datasetNames(ctx.cfg, id);
    if (names.length < MIN_IMAGES) throw new JobError(400, `add at least ${MIN_IMAGES} pictures first (${names.length} so far)`);
    const busy = await ctx.db.query(`SELECT COUNT(*) AS n FROM jobs WHERE model = $1 AND status IN ('queued','running')`, [TRAIN_MODEL_ID]);
    if (Number(busy.rows[0]?.n ?? 0) >= TRAIN_SLOTS) throw new JobError(503, "every training slot is busy; try again in a few minutes");

    const kind = String(r.kind) as Kind;
    const input = {
      images: names.map((n) => ctx.cfg.PUBLIC_ORIGIN + datasetPath(ctx.cfg, id, n)),
      trigger: String(r.trigger),
      kind,
      ...(r.class_word == null ? {} : { classWord: String(r.class_word) }),
      steps: STEPS[kind],
    };
    const job = await createJob(ctx, who, TRAIN_MODEL_ID, input, false, { spec: trainSpec });
    await ctx.db.query(`UPDATE characters SET job_id = $2, images = $3 WHERE id = $1`, [id, job.id, names.length]);
  } finally {
    await ctx.db.query(`UPDATE characters SET train_claim = NULL WHERE id = $1`, [id]);
  }
  return getCharacter(ctx, who.user.id, id);
}

/**
 * Delete a character: its pictures and its LoRA go at once. Not while it trains: the GPU time is
 * already being spent, so the training finishes (or fails) first.
 */
export async function deleteCharacter(ctx: Ctx, who: Principal, id: string): Promise<void> {
  const r = await owned(ctx, who.user.id, id);
  if (statusOf(r) === "training") throw new JobError(409, "this character is training; delete it once training ends");
  await ctx.db.query(`UPDATE characters SET deleted_at = now() WHERE id = $1`, [id]);
  await rm(datasetDir(ctx.cfg, id), { recursive: true, force: true });
  if (r.job_id != null && r.job_status === "done") await dropTrainingFiles(ctx, String(r.job_id));
}

async function dropTrainingFiles(ctx: Ctx, jobId: string) {
  await ctx.db.query(`UPDATE jobs SET output = (output - 'files') || '{"expired":true}'::jsonb WHERE id = $1 AND output ? 'files'`, [jobId]);
  await rm(jobDir(ctx.cfg, jobId), { recursive: true, force: true });
}

/**
 * Housekeeping, run every few minutes: pictures of trained or deleted characters, drafts left
 * untrained, the LoRA of a character deleted while it trained, and dataset folders with no character.
 */
export async function tidyCharacters(ctx: Ctx): Promise<{ datasets: number; drafts: number; loras: number }> {
  const { db, cfg } = ctx;
  let datasets = 0;
  const drafts = await db.query(
    `UPDATE characters SET deleted_at = now()
      WHERE deleted_at IS NULL AND job_id IS NULL AND created_at < now() - ($1 || ' days')::interval RETURNING id`,
    [String(DRAFT_DAYS)],
  );
  // a failed training's pictures are kept for a retry, but not forever
  const ended = await db.query(
    `${SELECT} WHERE c.deleted_at IS NULL AND j.status IN ('done','failed') AND j.finished_at < now() - ($1 || ' days')::interval`,
    [String(DRAFT_DAYS)],
  );
  let failed = 0;
  for (const r of ended.rows) {
    if (statusOf(r) !== "failed") continue;
    await db.query(`UPDATE characters SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL`, [r.id]);
    failed++;
  }
  let names: string[] = [];
  try {
    names = await readdir(join(cfg.FILES_DIR, "datasets"));
  } catch {
    /* none yet */
  }
  for (const n of names) {
    const keep = validCharacterId(n)
      ? (await db.query(`${SELECT} WHERE c.id = $1 AND c.deleted_at IS NULL`, [n])).rows[0]
      : undefined;
    if (keep && statusOf(keep) !== "ready") continue;
    await rm(join(cfg.FILES_DIR, "datasets", n), { recursive: true, force: true });
    datasets++;
  }
  const late = await db.query(
    `SELECT j.id FROM characters c JOIN jobs j ON j.id = c.job_id
      WHERE c.deleted_at IS NOT NULL AND j.status = 'done' AND j.output ? 'files'`,
  );
  for (const r of late.rows) await dropTrainingFiles(ctx, String(r.id));
  return { datasets, drafts: drafts.rows.length + failed, loras: late.rows.length };
}

/**
 * The worker input for a Z-Image job that names a character: its LoRA as a signed link, and the
 * prompt with the trigger word in it. Only the owner's ready characters can be used.
 */
export async function characterInput(ctx: Ctx, userId: number, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const r = await usableCharacter(ctx, userId, String(input.character));
  const { character: _c, strength, ...rest } = input;
  return {
    ...rest,
    prompt: withTrigger(String(input.prompt), String(r.trigger), String(r.kind) as Kind, r.class_word == null ? null : String(r.class_word)),
    lora: { url: ctx.cfg.PUBLIC_ORIGIN + signedPath(ctx.cfg, String(r.job_id), LORA), key: String(r.job_id), scale: Number(strength ?? 1) },
  };
}

/** The owner's trained character, or the reason it cannot be used. */
export async function usableCharacter(ctx: Ctx, userId: number, id: string): Promise<Record<string, unknown>> {
  const { rows } = await ctx.db.query(`${SELECT} WHERE c.id = $1 AND c.user_id = $2 AND c.deleted_at IS NULL`, [id, userId]);
  const r = rows[0];
  if (!r) throw new JobError(404, "character not found");
  if (statusOf(r) !== "ready") throw new JobError(409, "this character is not trained yet");
  const lora = join(jobDir(ctx.cfg, String(r.job_id)), LORA);
  if (!(await stat(lora).catch(() => null))?.isFile()) throw new JobError(409, "this character's LoRA is missing; train it again");
  return r;
}

/** Put the trigger word in the prompt if the user did not write it. */
export function withTrigger(prompt: string, trigger: string, kind: Kind, classWord: string | null = null): string {
  if (new RegExp(`\\b${trigger}\\b`, "i").test(prompt)) return prompt;
  if (kind === "style") return `${prompt}, in the style of ${trigger}`;
  return `${classWord ? `${trigger} ${classWord}` : trigger}, ${prompt}`;
}

export const trainPriceUsd = () => (Number(trainSpec.priceMicro({})) / 1e6).toFixed(2);
