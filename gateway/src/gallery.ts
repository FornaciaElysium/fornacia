import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.ts";
import type { Db, Queryable } from "./db.ts";
import { jobDir, signedPath, validName, type StoredFile } from "./files.ts";
import { JobError, type Ctx } from "./jobs.ts";
import { grantPromo } from "./ledger.ts";
import { modelById } from "./models.ts";
import { tierOf } from "./tiers.ts";
import type { Principal } from "./auth.ts";

/**
 * Public gallery and weekly contest.
 *
 * Owners publish their own image and video outputs. Anyone signed in may like an entry, but only
 * likes from wallets holding at least the Holder tier (by their lowest balance over the last day,
 * so a fresh wallet cannot buy in and vote) count as contest votes. Weeks start Monday 00:00 UTC;
 * an entry competes in the week it was published. A week is settled CONTEST_SETTLE_DELAY_HOURS
 * after it closes (time for moderators to act on reports): the best entries by votes cast before
 * the close win bonus credit, at most one prize per wallet.
 */

const DAY_MS = 86_400_000;
const GALLERY_KINDS = new Set(["image", "video"]);
export const MAX_PAGE = 48;
const MAX_TOP_OFFSET = 480;

/** Contest week of a moment: weeks start Monday 00:00 UTC (1970-01-01 was a Thursday). */
export const weekOf = (ms: number) => Math.floor((Math.floor(ms / DAY_MS) + 3) / 7);
export const weekStartMs = (week: number) => (week * 7 - 3) * DAY_MS;
export const weekEndMs = (week: number) => weekStartMs(week + 1);

export const isAdmin = (cfg: Config, wallet: string) =>
  cfg.ADMIN_WALLETS.split(",")
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean)
    .includes(wallet.toLowerCase());

export function prizesMicro(cfg: Config): bigint[] {
  return cfg.CONTEST_PRIZES_USD.split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const n = Number(s);
      if (!Number.isFinite(n) || n < 0 || n > 10_000) throw new Error(`bad CONTEST_PRIZES_USD entry ${s}`);
      return BigInt(Math.round(n * 1e6));
    });
}

export interface Entry {
  id: string;
  model: string;
  kind: string;
  url: string;
  prompt: string | null;
  author: string;
  likes: number;
  votes: number;
  week: number;
  createdAt: string;
  liked?: boolean;
  mine?: boolean;
}

const fileUrl = (cfg: Config, id: string) => `${cfg.PUBLIC_ORIGIN}/v1/gallery/${id}/file`;
const iso = (v: unknown) => (v instanceof Date ? v : new Date(String(v))).toISOString();

function entryOf(cfg: Config, r: Record<string, unknown>): Entry {
  return {
    id: String(r.job_id),
    model: String(r.model),
    kind: String(r.kind),
    url: fileUrl(cfg, String(r.job_id)),
    prompt: r.prompt == null ? null : String(r.prompt),
    author: String(r.wallet),
    likes: Number(r.likes),
    votes: Number(r.votes),
    week: Number(r.week),
    createdAt: iso(r.created_at),
  };
}

// created_us: the exact creation time in microseconds (a JS Date keeps only milliseconds), for paging
const CREATED_US = `(EXTRACT(EPOCH FROM g.created_at) * 1000000)::bigint`;
const SELECT = `SELECT g.job_id, g.user_id, g.model, g.kind, g.file, g.prompt, g.likes, g.votes, g.week, g.created_at, g.hidden, g.reports, u.wallet,
                       ${CREATED_US} AS created_us
                  FROM gallery g JOIN users u ON u.id = g.user_id`;

/** Entries as one viewer sees them: which they liked, and which are their own. */
async function forViewer(q: Queryable, cfg: Config, rows: Record<string, unknown>[], viewerId: number | null): Promise<Entry[]> {
  const entries = rows.map((r) => entryOf(cfg, r));
  if (viewerId == null || !entries.length) return entries;
  const liked = await q.query(`SELECT job_id FROM gallery_likes WHERE user_id = $1 AND job_id = ANY($2::text[])`, [
    viewerId,
    entries.map((e) => e.id),
  ]);
  const set = new Set(liked.rows.map((r) => String(r.job_id)));
  return entries.map((e, i) => ({ ...e, liked: set.has(e.id), mine: Number(rows[i]!.user_id) === viewerId }));
}

/** Reports a moderator has not looked at yet. */
const PENDING_REPORTS = `g.reports > g.reviewed_reports`;

/** Publish one of the caller's finished image or video outputs. Publishing again is a no-op. */
export async function publish(ctx: Ctx, who: Principal, jobId: string, showPrompt: boolean): Promise<Entry & { hidden: boolean }> {
  const { db, cfg } = ctx;
  const { rows } = await db.query(`SELECT id, model, input, status, output FROM jobs WHERE id = $1 AND user_id = $2`, [jobId, who.user.id]);
  const j = rows[0];
  if (!j) throw new JobError(404, "output not found");
  const existing = await db.query(`${SELECT} WHERE g.job_id = $1`, [jobId]);
  if (existing.rows[0]) return { ...entryOf(cfg, existing.rows[0]), hidden: Boolean(existing.rows[0].hidden), mine: true };

  if (j.status !== "done") throw new JobError(409, "only finished outputs can be published");
  const spec = modelById.get(String(j.model));
  if (!spec || !GALLERY_KINDS.has(spec.kind)) throw new JobError(400, "only images and videos can go in the gallery");
  const output = (typeof j.output === "string" ? JSON.parse(j.output) : j.output) as { files?: StoredFile[] } | null;
  const want = spec.kind === "image" ? "image/" : "video/";
  const file = output?.files?.find((f) => validName(f.name) && String(f.contentType).startsWith(want));
  if (!file) throw new JobError(409, "this output's file has expired");
  const st = await stat(join(jobDir(cfg, jobId), file.name)).catch(() => null);
  if (!st?.isFile()) throw new JobError(409, "this output's file has expired");

  const input = (typeof j.input === "string" ? JSON.parse(j.input) : j.input) as { prompt?: unknown } | null;
  const prompt = showPrompt && typeof input?.prompt === "string" ? input.prompt.slice(0, 2000) : null;

  await db.tx(async (q) => {
    // serialise this user's publishing so the daily limit cannot be raced
    await q.query(`SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE`, [who.user.id]);
    const n = await q.query(`SELECT COUNT(*) AS n FROM gallery WHERE user_id = $1 AND created_at > now() - interval '1 day'`, [who.user.id]);
    if (Number(n.rows[0]?.n ?? 0) >= cfg.GALLERY_DAILY_PUBLISH) {
      throw new JobError(429, `at most ${cfg.GALLERY_DAILY_PUBLISH} outputs a day can be published`);
    }
    await q.query(
      `INSERT INTO gallery (job_id, user_id, model, kind, file, prompt, week) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (job_id) DO NOTHING`,
      [jobId, who.user.id, spec.id, spec.kind, file.name, prompt, weekOf(Date.now())],
    );
  });
  const r = (await db.query(`${SELECT} WHERE g.job_id = $1`, [jobId])).rows[0]!;
  return { ...entryOf(cfg, r), hidden: Boolean(r.hidden), mine: true };
}

/**
 * Take an entry out of the gallery (its likes go with it). An entry that is hidden, or has reports a
 * moderator has not seen yet, is not deleted: it is withdrawn (hidden for good), so taking it down
 * and publishing it again can neither bring it back nor wipe its reports.
 */
export async function unpublish(db: Db, who: Principal, jobId: string): Promise<void> {
  await db.tx(async (q) => {
    const { rows } = await q.query(`SELECT hidden, reports, reviewed_reports FROM gallery WHERE job_id = $1 AND user_id = $2 FOR UPDATE`, [jobId, who.user.id]);
    const g = rows[0];
    if (!g || g.hidden) return;
    if (Number(g.reports) > Number(g.reviewed_reports)) {
      await q.query(`UPDATE gallery SET hidden = true, reviewed = true, reviewed_reports = reports WHERE job_id = $1`, [jobId]);
    } else {
      await q.query(`DELETE FROM gallery WHERE job_id = $1`, [jobId]);
    }
  });
}

export async function like(ctx: Ctx, who: Principal, jobId: string, on: boolean): Promise<{ likes: number; votes: number; liked: boolean }> {
  const counts = on ? (await ctx.tierOf(who.user.wallet)).tier !== "none" : false;
  return ctx.db.tx(async (q) => {
    const { rows } = await q.query(`SELECT user_id, hidden, week FROM gallery WHERE job_id = $1 FOR UPDATE`, [jobId]);
    const g = rows[0];
    if (!g || g.hidden) throw new JobError(404, "entry not found");
    if (Number(g.user_id) === who.user.id) throw new JobError(400, "you cannot like your own entry");
    if (!on && Date.now() >= weekEndMs(Number(g.week))) {
      // a vote cast before the close is part of that week's result: it cannot be taken back later
      const mine = await q.query(`SELECT created_at FROM gallery_likes WHERE job_id = $1 AND user_id = $2`, [jobId, who.user.id]);
      const at = mine.rows[0]?.created_at;
      if (at != null && new Date(String(at instanceof Date ? at.toISOString() : at)).getTime() < weekEndMs(Number(g.week))) {
        throw new JobError(409, "votes for a closed contest week are final");
      }
    }
    if (on) {
      const ins = await q.query(
        `INSERT INTO gallery_likes (job_id, user_id, counts) VALUES ($1,$2,$3) ON CONFLICT (job_id, user_id) DO NOTHING RETURNING counts`,
        [jobId, who.user.id, counts],
      );
      if (ins.rows.length) {
        await q.query(`UPDATE gallery SET likes = likes + 1, votes = votes + $2 WHERE job_id = $1`, [jobId, counts ? 1 : 0]);
      }
    } else {
      const del = await q.query(`DELETE FROM gallery_likes WHERE job_id = $1 AND user_id = $2 RETURNING counts`, [jobId, who.user.id]);
      if (del.rows.length) {
        await q.query(`UPDATE gallery SET likes = likes - 1, votes = votes - $2 WHERE job_id = $1`, [jobId, del.rows[0]!.counts ? 1 : 0]);
      }
    }
    const after = await q.query(`SELECT likes, votes FROM gallery WHERE job_id = $1`, [jobId]);
    return { likes: Number(after.rows[0]!.likes), votes: Number(after.rows[0]!.votes), liked: on };
  });
}

/** One report per wallet per entry; enough of them hide the entry until a moderator reviews it. */
export async function report(ctx: Ctx, who: Principal, jobId: string, reason: string): Promise<{ hidden: boolean }> {
  return ctx.db.tx(async (q) => {
    const { rows } = await q.query(`SELECT user_id, hidden, reviewed FROM gallery WHERE job_id = $1 FOR UPDATE`, [jobId]);
    const g = rows[0];
    if (!g) throw new JobError(404, "entry not found");
    if (g.hidden) return { hidden: true };
    if (Number(g.user_id) === who.user.id) throw new JobError(400, "remove your own entry instead of reporting it");
    const ins = await q.query(
      `INSERT INTO gallery_reports (job_id, user_id, reason) VALUES ($1,$2,$3) ON CONFLICT (job_id, user_id) DO NOTHING RETURNING job_id`,
      [jobId, who.user.id, reason.slice(0, 500)],
    );
    if (!ins.rows.length) return { hidden: false };
    const upd = await q.query(
      `UPDATE gallery SET reports = reports + 1,
              hidden = hidden OR (NOT reviewed AND reports + 1 >= $2)
        WHERE job_id = $1 RETURNING hidden`,
      [jobId, ctx.cfg.GALLERY_HIDE_REPORTS],
    );
    const hidden = Boolean(upd.rows[0]!.hidden);
    if (hidden) console.warn(`[gallery] ${jobId.slice(0, 10)} hidden after reports; waiting for review`);
    return { hidden };
  });
}

/**
 * Moderator decision: hide or show. Either way the entry counts as reviewed: reports no longer hide
 * it by themselves, but new reports still bring it back to the review queue.
 */
export async function moderate(db: Db, jobId: string, hidden: boolean): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE gallery SET hidden = $2, reviewed = true, reviewed_reports = reports WHERE job_id = $1 RETURNING job_id`,
    [jobId, hidden],
  );
  return rows.length > 0;
}

export async function listGallery(
  ctx: Ctx,
  opts: { sort: "top" | "new"; week?: number; offset?: number; before?: { us: bigint; id: string } | null; limit?: number },
  viewerId: number | null,
): Promise<{ entries: Entry[]; next: string | null }> {
  const { db, cfg } = ctx;
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 24), 1), MAX_PAGE);
  let rows: Record<string, unknown>[];
  let next: string | null = null;
  if (opts.sort === "top") {
    const week = opts.week ?? weekOf(Date.now());
    const offset = Math.min(Math.max(Math.trunc(opts.offset ?? 0), 0), MAX_TOP_OFFSET);
    rows = (
      await db.query(`${SELECT} WHERE g.week = $1 AND NOT g.hidden ORDER BY g.votes DESC, g.likes DESC, g.created_at ASC, g.job_id ASC LIMIT $2 OFFSET $3`, [
        week,
        limit + 1,
        offset,
      ])
    ).rows;
    if (rows.length > limit && offset + limit <= MAX_TOP_OFFSET) next = String(offset + limit);
  } else {
    rows = opts.before
      ? (
          await db.query(`${SELECT} WHERE NOT g.hidden AND (${CREATED_US}, g.job_id) < ($1::bigint, $2) ORDER BY g.created_at DESC, g.job_id DESC LIMIT $3`, [
            opts.before.us.toString(),
            opts.before.id,
            limit + 1,
          ])
        ).rows
      : (await db.query(`${SELECT} WHERE NOT g.hidden ORDER BY g.created_at DESC, g.job_id DESC LIMIT $1`, [limit + 1])).rows;
    if (rows.length > limit) {
      const last = rows[limit - 1]!;
      next = `${String(last.created_us)}~${String(last.job_id)}`;
    }
  }
  return { entries: await forViewer(db, cfg, rows.slice(0, limit), viewerId), next };
}

/** The caller's own entries, hidden ones included (marked), newest first. */
export async function myEntries(ctx: Ctx, userId: number): Promise<(Entry & { hidden: boolean })[]> {
  const { rows } = await ctx.db.query(`${SELECT} WHERE g.user_id = $1 ORDER BY g.created_at DESC LIMIT 200`, [userId]);
  return rows.map((r) => ({ ...entryOf(ctx.cfg, r), hidden: Boolean(r.hidden), mine: true }));
}

/**
 * Entries with reports a moderator has not seen yet (hidden ones first). Their media comes as a
 * signed, expiring link, because a hidden entry is not served at its public address.
 */
export async function reviewQueue(ctx: Ctx): Promise<(Entry & { hidden: boolean; reports: number; reasons: string[] })[]> {
  const { rows } = await ctx.db.query(`${SELECT} WHERE ${PENDING_REPORTS} ORDER BY g.hidden DESC, g.reports DESC, g.created_at DESC LIMIT 100`);
  const out = [];
  for (const r of rows) {
    const rs = await ctx.db.query(`SELECT reason FROM gallery_reports WHERE job_id = $1 AND reason <> '' ORDER BY created_at DESC LIMIT 10`, [r.job_id]);
    const name = String(r.file);
    out.push({
      ...entryOf(ctx.cfg, r),
      url: validName(name) ? ctx.cfg.PUBLIC_ORIGIN + signedPath(ctx.cfg, String(r.job_id), name) : "",
      hidden: Boolean(r.hidden),
      reports: Number(r.reports),
      reasons: rs.rows.map((x) => String(x.reason)),
    });
  }
  return out;
}

/** Where a published, visible entry's file is on disk (null: not published, hidden or gone). */
export async function galleryFile(ctx: Ctx, jobId: string): Promise<{ path: string; name: string } | null> {
  const { rows } = await ctx.db.query(`SELECT file FROM gallery WHERE job_id = $1 AND NOT hidden`, [jobId]);
  const name = rows[0] ? String(rows[0].file) : null;
  if (!name || !validName(name)) return null;
  return { path: join(jobDir(ctx.cfg, jobId), name), name };
}

export interface Winner {
  rank: number;
  id: string;
  author: string;
  model: string;
  kind: string;
  votes: number;
  prizeUsd: string;
}

/**
 * Settle every closed week past its review delay. A week waits while any of its entries is hidden by
 * reports a moderator has not reviewed, so throwaway reports cannot knock a leader out.
 *
 * Votes are re-checked at the close: a like counts only if it was cast before the close and its wallet
 * held at least the Holder rank over the 24 hours before the close (the lowest balance in that window,
 * as the tier rule always uses). A wallet that sold after voting no longer counts, and one bag of
 * tokens passed from wallet to wallet counts once per entry. Entries rank by those votes (ties: the
 * earlier entry), one prize per wallet, at least CONTEST_MIN_VOTES votes. The week's record and its
 * prizes commit in one transaction, so a week is paid exactly once.
 */
export async function settleContests(ctx: Ctx, nowMs = Date.now()): Promise<{ week: number; winners: Winner[] }[]> {
  const { db, cfg } = ctx;
  const prizes = prizesMicro(cfg);
  const delayMs = cfg.CONTEST_SETTLE_DELAY_HOURS * 3_600_000;
  const { rows } = await db.query(
    `SELECT DISTINCT week FROM gallery g WHERE week < $1 AND NOT EXISTS (SELECT 1 FROM contest_weeks c WHERE c.week = g.week) ORDER BY week`,
    [weekOf(nowMs)],
  );
  const done: { week: number; winners: Winner[] }[] = [];
  for (const { week: w } of rows) {
    const week = Number(w);
    const end = weekEndMs(week);
    const endIso = new Date(end).toISOString();
    if (nowMs < end + delayMs) continue;
    const waiting = await db.query(`SELECT COUNT(*) AS n FROM gallery g WHERE g.week = $1 AND g.hidden AND NOT g.reviewed`, [week]);
    if (Number(waiting.rows[0]?.n ?? 0) > 0) {
      console.warn(`[contest] week ${week} waits: ${waiting.rows[0]!.n} hidden entries need a moderator`);
      continue;
    }
    // who held the Holder rank over the last 24 hours of the week
    const voters = await db.query(
      `SELECT DISTINCT l.user_id, u.wallet FROM gallery_likes l JOIN gallery g ON g.job_id = l.job_id JOIN users u ON u.id = l.user_id
        WHERE g.week = $1 AND l.created_at < $2::timestamptz`,
      [week, endIso],
    );
    const eligible: number[] = [];
    for (const v of voters.rows) {
      if ((await tierOf(db, cfg, String(v.wallet), Math.floor(end / 1000))).tier !== "none") eligible.push(Number(v.user_id));
    }
    const settled = await db.tx(async (q) => {
      const ranked = await q.query(
        `SELECT g.job_id, g.user_id, u.wallet, g.model, g.kind,
                COUNT(l.user_id) FILTER (WHERE l.created_at < $2::timestamptz AND l.user_id = ANY($3::bigint[])) AS score
           FROM gallery g JOIN users u ON u.id = g.user_id
           LEFT JOIN gallery_likes l ON l.job_id = g.job_id
          WHERE g.week = $1 AND NOT g.hidden
          GROUP BY g.job_id, g.user_id, u.wallet, g.model, g.kind, g.created_at
          ORDER BY score DESC, g.created_at ASC, g.job_id ASC`,
        [week, endIso, eligible],
      );
      const winners: (Winner & { userId: number; prizeMicro: bigint })[] = [];
      const seen = new Set<number>();
      for (const r of ranked.rows) {
        if (winners.length >= prizes.length) break;
        const votes = Number(r.score);
        if (votes < cfg.CONTEST_MIN_VOTES) break; // ordered by score: nobody further down qualifies
        const uid = Number(r.user_id);
        if (seen.has(uid)) continue;
        seen.add(uid);
        const prize = prizes[winners.length]!;
        winners.push({
          rank: winners.length + 1,
          id: String(r.job_id),
          author: String(r.wallet),
          model: String(r.model),
          kind: String(r.kind),
          votes,
          prizeUsd: (Number(prize) / 1e6).toFixed(2),
          userId: uid,
          prizeMicro: prize,
        });
      }
      const pub: Winner[] = winners.map(({ userId: _u, prizeMicro: _p, ...w }) => w);
      const ins = await q.query(`INSERT INTO contest_weeks (week, winners) VALUES ($1,$2) ON CONFLICT (week) DO NOTHING RETURNING week`, [
        week,
        JSON.stringify(pub),
      ]);
      if (!ins.rows.length) return null; // another run got there first
      for (const x of winners) {
        if (x.prizeMicro > 0n) await grantPromo(q, x.userId, `contest:${week}:${x.rank}`, x.prizeMicro, { week, rank: x.rank, entry: x.id });
      }
      return pub;
    });
    if (settled) done.push({ week, winners: settled });
  }
  return done;
}

export async function contestView(ctx: Ctx, nowMs = Date.now()) {
  const { db, cfg } = ctx;
  const week = weekOf(nowMs);
  const leaders = await listGallery(ctx, { sort: "top", week, limit: 10 }, null);
  const past = await db.query(`SELECT week, winners, settled_at FROM contest_weeks ORDER BY week DESC LIMIT 8`);
  return {
    week,
    startsAt: new Date(weekStartMs(week)).toISOString(),
    endsAt: new Date(weekEndMs(week)).toISOString(),
    settleDelayHours: cfg.CONTEST_SETTLE_DELAY_HOURS,
    prizesUsd: prizesMicro(cfg).map((p) => (Number(p) / 1e6).toFixed(2)),
    minVotes: cfg.CONTEST_MIN_VOTES,
    leaders: leaders.entries,
    results: past.rows.map((r) => ({
      week: Number(r.week),
      startsAt: new Date(weekStartMs(Number(r.week))).toISOString(),
      winners: ((typeof r.winners === "string" ? JSON.parse(r.winners) : r.winners) as Winner[]).map((w) => ({ ...w, url: fileUrl(cfg, w.id) })),
    })),
  };
}
