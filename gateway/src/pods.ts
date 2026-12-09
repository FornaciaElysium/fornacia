import { randomBytes } from "node:crypto";
import type { Config } from "./config.ts";
import { big, type Db } from "./db.ts";
import { JobError, type Ctx } from "./jobs.ts";
import { charge, getBalance, settle, InsufficientCredits } from "./ledger.ts";
import type { Principal } from "./auth.ts";
import { NoCapacity, type PodInfo, type PodProvider } from "./providers/pods.ts";

/**
 * GPU rental catalogue. Our prices per hour are our own; each must stay above what the provider
 * charges us (checked live before every start, see MIN_MARGIN).
 */
export interface PodGpu {
  id: string;
  title: string;
  vramGb: number;
  class: "consumer" | "pro" | "datacenter" | "top";
  providerIds: string[]; // tried in order
  priceHr: number; // USD per hour we charge
}

export const POD_GPUS: PodGpu[] = [
  { id: "rtx3090", title: "RTX 3090", vramGb: 24, class: "consumer", providerIds: ["NVIDIA GeForce RTX 3090"], priceHr: 0.65 },
  { id: "l4", title: "L4", vramGb: 24, class: "consumer", providerIds: ["NVIDIA L4"], priceHr: 0.89 },
  { id: "rtx4090", title: "RTX 4090", vramGb: 24, class: "consumer", providerIds: ["NVIDIA GeForce RTX 4090"], priceHr: 1.15 },
  { id: "rtx5090", title: "RTX 5090", vramGb: 32, class: "consumer", providerIds: ["NVIDIA GeForce RTX 5090"], priceHr: 1.79 },
  { id: "a40", title: "A40", vramGb: 48, class: "pro", providerIds: ["NVIDIA A40"], priceHr: 0.79 },
  { id: "a6000", title: "RTX A6000", vramGb: 48, class: "pro", providerIds: ["NVIDIA RTX A6000"], priceHr: 0.89 },
  { id: "l40", title: "L40", vramGb: 48, class: "pro", providerIds: ["NVIDIA L40"], priceHr: 1.09 },
  { id: "l40s", title: "L40S", vramGb: 48, class: "pro", providerIds: ["NVIDIA L40S"], priceHr: 1.42 },
  { id: "a100", title: "A100 80GB", vramGb: 80, class: "pro", providerIds: ["NVIDIA A100 80GB PCIe", "NVIDIA A100-SXM4-80GB"], priceHr: 2.79 },
  { id: "h100", title: "H100 80GB", vramGb: 80, class: "datacenter", providerIds: ["NVIDIA H100 80GB HBM3", "NVIDIA H100 PCIe"], priceHr: 5.59 },
  { id: "h200", title: "H200 141GB", vramGb: 141, class: "top", providerIds: ["NVIDIA H200"], priceHr: 6.79 },
  { id: "b200", title: "B200 180GB", vramGb: 180, class: "top", providerIds: ["NVIDIA B200"], priceHr: 11.49 },
];
export const podGpuById = new Map(POD_GPUS.map((g) => [g.id, g]));

export const POD_IMAGES: Record<string, string> = {
  pytorch: "runpod/pytorch:2.2.0-cu1281-torch280-ubuntu2404", // PyTorch 2.8, CUDA 12.8, Jupyter + SSH
};

/** Provider cost must leave at least this share of our price. */
const MIN_MARGIN = 0.1;
const SSH_KEY_RE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-ssh-ed25519@openssh\.com) [A-Za-z0-9+/=]{40,8000}( [^\n\r]{0,200})?$/;

const microHr = (usd: number) => BigInt(Math.round(usd * 1e6));

export interface PodCtx extends Ctx {
  pods: PodProvider;
}

export function podBudgets(cfg: Config): Record<string, number> {
  return JSON.parse(cfg.POD_BUDGETS_USD) as Record<string, number>;
}

/** Provider spend per GPU class since POD_BUDGET_SINCE, in micro-USD. */
export async function classSpend(db: Db, cfg: Config, nowSec = Math.floor(Date.now() / 1000)): Promise<Map<string, bigint>> {
  const { rows } = await db.query(
    `SELECT class,
            COALESCE(SUM(cost_micro_hr * GREATEST(0, EXTRACT(EPOCH FROM (COALESCE(ended_at, to_timestamp($2)) - created_at)))::bigint / 3600), 0) AS spent
       FROM pods WHERE created_at >= $1 GROUP BY class`,
    [cfg.POD_BUDGET_SINCE, nowSec],
  );
  return new Map(rows.map((r) => [String(r.class), big(String(r.spent).split(".")[0])]));
}

/** What each GPU can still run for from our prepaid budget, and whether its price is safe now. */
export async function capacity(ctx: PodCtx) {
  const budgets = podBudgets(ctx.cfg);
  const spent = await classSpend(ctx.db, ctx.cfg);
  let prices = new Map<string, number | null>();
  try {
    prices = await ctx.pods.prices();
  } catch {
    // provider catalogue unreachable: report unknown cost
  }
  return POD_GPUS.map((g) => {
    const cost = g.providerIds.map((id) => prices.get(id)).find((p): p is number => p != null && p > 0) ?? null;
    const left = microHr(budgets[g.class] ?? 0) - (spent.get(g.class) ?? 0n);
    const priceOk = cost != null && cost <= g.priceHr * (1 - MIN_MARGIN);
    const hoursLeft = cost ? Math.max(0, Number(left) / 1e6 / cost) : 0;
    return {
      id: g.id,
      title: g.title,
      vramGb: g.vramGb,
      class: g.class,
      priceUsdHr: g.priceHr.toFixed(2),
      available: priceOk && hoursLeft >= 0.25,
      hoursLeft: Math.floor(hoursLeft * 10) / 10,
    };
  });
}

export interface PodRow {
  id: string;
  user_id: number;
  gpu: string;
  class: string;
  provider_ref: string | null;
  status: string;
  price_micro_hr: string;
  cost_micro_hr: string;
  billed_until: string;
  billed_micro: string;
  access: { jupyterPassword?: string } | string | null;
  end_reason: string | null;
  created_at: string;
  ended_at: string | null;
}

export async function startPod(
  ctx: PodCtx,
  who: Principal,
  body: { gpu?: string; image?: string; sshPublicKey?: string; diskGb?: number },
): Promise<Record<string, unknown>> {
  const { db, cfg } = ctx;
  const g = podGpuById.get(String(body.gpu ?? ""));
  if (!g) throw new JobError(400, "unknown gpu");
  const image = POD_IMAGES[String(body.image ?? "pytorch")];
  if (!image) throw new JobError(400, "unknown image");
  const key = String(body.sshPublicKey ?? "").trim();
  if (!SSH_KEY_RE.test(key)) throw new JobError(400, "sshPublicKey must be one OpenSSH public key line");
  const disk = Math.round(Number(body.diskGb ?? 40));
  if (!(disk >= 20 && disk <= cfg.POD_MAX_DISK_GB)) throw new JobError(400, `diskGb must be 20 to ${cfg.POD_MAX_DISK_GB}`);

  // Pod billing runs per minute outside any key's daily cap, so a capped key must not start one.
  if (who.apiKeyId != null && who.dailyCapMicro != null) {
    throw new JobError(403, "API keys with a daily spend cap cannot rent GPUs; use a wallet session or a key without a cap");
  }

  const t = await ctx.tierOf(who.user.wallet);
  if (!t.perks.gpuClasses.includes(g.class)) throw new JobError(403, `${g.title} needs a higher holder tier`);

  // live price and budget checks before anything is created
  const cap = (await capacity(ctx)).find((c) => c.id === g.id)!;
  if (!cap.available) throw new JobError(503, `${g.title} is not available right now`);

  const price = microHr(g.priceHr);
  const id = "pod_" + randomBytes(12).toString("hex");
  const password = randomBytes(12).toString("base64url");
  await db.tx(async (q) => {
    await q.query(`SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE`, [who.user.id]);
    const open = await q.query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(price_micro_hr), 0) AS hr FROM pods WHERE user_id = $1 AND status IN ('starting','running')`,
      [who.user.id],
    );
    if (Number(open.rows[0]!.n) >= t.perks.concurrentJobs) throw new JobError(429, `at most ${t.perks.concurrentJobs} pods at once on the ${t.perks.title} tier`);
    const b = await getBalance(q, who.user.id);
    // enough for every open pod of this user plus the new one, not just the new one
    const need = ((big(open.rows[0]!.hr) + price) * BigInt(cfg.POD_MIN_START_MIN)) / 60n;
    if (b.totalMicro < need) throw new InsufficientCredits(need, b.totalMicro);
    await q.query(
      `INSERT INTO pods (id, user_id, gpu, class, status, price_micro_hr, billed_until, access)
       VALUES ($1,$2,$3,$4,'starting',$5, now(), $6)`,
      [id, who.user.id, g.id, g.class, price.toString(), JSON.stringify({ jupyterPassword: password })],
    );
  });

  let info: PodInfo;
  try {
    info = await ctx.pods.create({
      name: id,
      gpuTypeIds: g.providerIds,
      image,
      diskGb: disk,
      env: { PUBLIC_KEY: key, JUPYTER_PASSWORD: password },
      ports: ["22/tcp", "8888/http"],
    });
  } catch (e) {
    await db.query(`UPDATE pods SET status='failed', end_reason=$2, ended_at=now() WHERE id=$1`, [id, e instanceof NoCapacity ? "no capacity" : "provider error"]);
    // (a pod the provider made anyway is found by name and terminated by reconcilePods)
    if (e instanceof NoCapacity) throw new JobError(503, `${g.title} has no free machines right now; try another GPU`);
    throw e;
  }
  // The machine may have landed on another cloud than the one priced: never run one at a loss.
  if (info.costPerHr > g.priceHr * (1 - MIN_MARGIN)) {
    await ctx.pods.terminate(info.ref);
    await db.query(`UPDATE pods SET status='failed', end_reason='no capacity', ended_at=now() WHERE id=$1`, [id]);
    throw new JobError(503, `${g.title} has no free machines at this price right now; try another GPU`);
  }
  // Billing starts when the provider starts charging us: now. Only while the row is still
  // 'starting': if the owner stopped it during create, the new machine is terminated at once.
  const upd = await db.query(
    `UPDATE pods SET provider_ref=$2, cost_micro_hr=$3, billed_until=now() WHERE id=$1 AND status='starting' RETURNING id`,
    [id, info.ref, microHr(info.costPerHr).toString()],
  );
  if (!upd.rows.length) {
    await ctx.pods.terminate(info.ref);
    throw new JobError(409, "the pod was stopped while it was starting");
  }
  return podView(ctx, (await podRow(db, id))!, info);
}

export async function podRow(db: Db, id: string, userId?: number): Promise<PodRow | null> {
  const { rows } = userId == null
    ? await db.query(`SELECT * FROM pods WHERE id = $1`, [id])
    : await db.query(`SELECT * FROM pods WHERE id = $1 AND user_id = $2`, [id, userId]);
  return (rows[0] as unknown as PodRow) ?? null;
}

export async function podView(ctx: PodCtx, r: PodRow, live?: PodInfo | null) {
  const g = podGpuById.get(r.gpu);
  const access = typeof r.access === "string" ? JSON.parse(r.access) : (r.access ?? {});
  const open = r.status === "starting" || r.status === "running";
  if (open && live === undefined && r.provider_ref) live = await ctx.pods.get(r.provider_ref).catch(() => null);
  const price = big(r.price_micro_hr);
  let minutesLeft: number | null = null;
  if (open) {
    const b = await getBalance(ctx.db, Number(r.user_id));
    minutesLeft = price > 0n ? Math.floor(Number((b.totalMicro * 60n) / price)) : null;
  }
  return {
    id: r.id,
    gpu: r.gpu,
    title: g?.title ?? r.gpu,
    status: open && live ? (live.state === "running" ? "running" : live.state === "starting" ? "starting" : r.status) : r.status,
    priceUsdHr: (Number(price) / 1e6).toFixed(2),
    billedUsd: (Number(r.billed_micro) / 1e6).toFixed(6),
    minutesLeft,
    ssh: open && live?.ssh ? `ssh root@${live.ssh.host} -p ${live.ssh.port}` : null,
    jupyter: open && live?.http[8888] ? { url: live.http[8888], password: access.jupyterPassword ?? null } : null,
    endReason: r.end_reason,
    createdAt: new Date(r.created_at).toISOString(),
    endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
  };
}

export async function stopPod(ctx: PodCtx, r: PodRow, reason: string): Promise<void> {
  // stop billing at the decision; then make sure the provider stops too
  await billPod(ctx, r.id);
  await ctx.db.query(`UPDATE pods SET status='stopping', end_reason=COALESCE(end_reason,$2) WHERE id=$1 AND status IN ('starting','running')`, [r.id, reason]);
  if (r.provider_ref) await ctx.pods.terminate(r.provider_ref);
  await ctx.db.query(`UPDATE pods SET status='terminated', ended_at=COALESCE(ended_at, now()) WHERE id=$1 AND status='stopping'`, [r.id]);
}

/**
 * Charge one pod up to now. Returns the user's balance left after the charge, or null when the
 * pod is no longer billable. Takes what is there if credits run out (never goes negative).
 */
export async function billPod(ctx: PodCtx, podId: string, nowMs = Date.now()): Promise<bigint | null> {
  return ctx.db.tx(async (q) => {
    const { rows } = await q.query(`SELECT * FROM pods WHERE id = $1 FOR UPDATE`, [podId]);
    const r = rows[0] as unknown as PodRow | undefined;
    if (!r || !(r.status === "starting" || r.status === "running")) return null;
    const from = new Date(r.billed_until).getTime();
    const secs = Math.floor((nowMs - from) / 1000);
    if (secs <= 0) return (await getBalance(q, Number(r.user_id))).totalMicro;
    const price = big(r.price_micro_hr);
    let amount = (price * BigInt(secs)) / 3600n;
    await q.query(`SELECT 1 FROM balances WHERE user_id = $1 FOR UPDATE`, [r.user_id]);
    const bal = await getBalance(q, Number(r.user_id));
    if (amount > bal.totalMicro) amount = bal.totalMicro;
    const ref = `pod:${r.id}:${from}`;
    if (amount > 0n) {
      const c = await charge(q, Number(r.user_id), ref, amount);
      await settle(q, Number(r.user_id), ref, c.burnUnits); // GPU time is used the moment it is billed
    }
    await q.query(`UPDATE pods SET billed_until = billed_until + make_interval(secs => $2), billed_micro = billed_micro + $3 WHERE id = $1`, [
      r.id,
      secs,
      amount.toString(),
    ]);
    return bal.totalMicro - amount;
  });
}

/**
 * Every minute: bill all open pods, follow their state at the provider, and stop any whose owner
 * has less than POD_STOP_AT_MIN minutes of credit left.
 */
/**
 * Safety net: terminate provider pods named like ours (pod_ + 24 hex) that the database does not
 * hold as open, e.g. created after a timeout or stopped while starting. Pods not named like ours
 * (anything else on the provider account) are never touched. A row still 'starting' without a
 * provider reference is left alone: its create call may still be returning.
 */
export async function reconcilePods(ctx: PodCtx): Promise<number> {
  const live = await ctx.pods.list();
  let killed = 0;
  for (const p of live) {
    if (!/^pod_[0-9a-f]{24}$/.test(p.name)) continue;
    const r = await podRow(ctx.db, p.name);
    const open = r && (r.status === "starting" || r.status === "running") && (r.provider_ref === p.ref || (r.provider_ref == null && r.status === "starting"));
    if (open) continue;
    await ctx.pods.terminate(p.ref);
    console.error(`[pods] terminated untracked pod ${p.ref} (${p.name}, row ${r?.status ?? "missing"})`);
    killed++;
  }
  return killed;
}

export async function tickPods(ctx: PodCtx): Promise<{ billed: number; stopped: number }> {
  const { rows } = await ctx.db.query(`SELECT * FROM pods WHERE status IN ('starting','running','stopping')`);
  let billed = 0;
  let stopped = 0;
  // the stop line covers all of a user's open pods together, not each one alone
  const hourly = new Map<number, bigint>();
  for (const raw of rows) {
    const r = raw as unknown as PodRow;
    if (r.status !== "stopping") hourly.set(Number(r.user_id), (hourly.get(Number(r.user_id)) ?? 0n) + big(r.price_micro_hr));
  }
  for (const raw of rows) {
    const r = raw as unknown as PodRow;
    try {
      if (r.status === "stopping") {
        await stopPod(ctx, r, "stopped");
        continue;
      }
      const left = await billPod(ctx, r.id);
      billed++;
      const live = r.provider_ref ? await ctx.pods.get(r.provider_ref) : null;
      if (r.provider_ref && (!live || live.state === "terminated" || live.state === "exited" || live.state === "failed")) {
        await ctx.db.query(`UPDATE pods SET status='terminated', end_reason=COALESCE(end_reason,$2), ended_at=now() WHERE id=$1`, [r.id, "ended at provider"]);
        if (live && live.state !== "terminated") await ctx.pods.terminate(r.provider_ref);
        stopped++;
        continue;
      }
      if (live?.state === "running" && r.status === "starting") await ctx.db.query(`UPDATE pods SET status='running' WHERE id=$1`, [r.id]);
      const floor = ((hourly.get(Number(r.user_id)) ?? big(r.price_micro_hr)) * BigInt(ctx.cfg.POD_STOP_AT_MIN)) / 60n;
      if (left != null && left < floor) {
        await stopPod(ctx, r, "credits ran out");
        stopped++;
      }
    } catch (e) {
      console.error(`[pods] ${r.id}:`, (e as Error).message);
    }
  }
  try {
    stopped += await reconcilePods(ctx);
  } catch (e) {
    console.error(`[pods] reconcile:`, (e as Error).message);
  }
  return { billed, stopped };
}
