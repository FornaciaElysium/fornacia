import { z } from "zod";
import type { Principal } from "./auth.ts";
import { brand } from "./brand.ts";
import { createJob, JobError, listJobs, pollJob, priceFor, type Ctx } from "./jobs.ts";
import { InsufficientCredits } from "./ledger.ts";
import { modelById, models } from "./models.ts";
import { capacity, podRow, podView, startPod, stopPod, type PodCtx } from "./pods.ts";
import { listCharacters } from "./characters.ts";
import { receiptProof } from "./workers/receipts.ts";

/**
 * MCP server (Streamable HTTP transport, JSON responses, stateless): POST /mcp with one JSON-RPC
 * message. The caller authenticates like any API call (Bearer API key), so every tool acts for
 * that key's wallet and the key's daily spend cap applies.
 */

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const usd = (micro: bigint | string) => (Number(micro) / 1e6).toFixed(6);

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: unknown; isError?: boolean };

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
  pods?: boolean; // listed only while GPU rental is open
  run: (args: Record<string, unknown>, who: Principal) => Promise<unknown>;
}

export interface McpDeps {
  ctx: Ctx;
  /** The same account summary as GET /v1/me. */
  account: (who: Principal) => Promise<Record<string, unknown>>;
  /** Time to wait for a job before handing back its id (tests shorten it). */
  waitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** The list price of one output, without running it. */
export function quote(modelId: string, input: unknown): { model: string; priceUsd: string; freeEligible: boolean } {
  const spec = modelById.get(modelId);
  if (!spec) throw new JobError(404, `unknown model ${modelId}`);
  const parsed = spec.input.safeParse(input ?? {});
  if (!parsed.success) throw new JobError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return { model: spec.id, priceUsd: usd(priceFor(spec, parsed.data)), freeEligible: spec.freeEligible };
}

export function modelCatalogue(ctx: Ctx) {
  return models.map((m) => ({
    id: m.id,
    kind: m.kind,
    title: m.title,
    license: m.license,
    freeForHolders: m.freeEligible,
    available: ctx.provider.supports ? ctx.provider.supports(m.id) : true,
    inputSchema: z.toJSONSchema(m.input, { io: "input" }),
  }));
}

const str = (v: unknown, what: string) => {
  if (typeof v !== "string" || !v) throw new JobError(400, `${what} is required`);
  return v;
};

export function mcpHandler(deps: McpDeps) {
  const { ctx } = deps;
  const waitMs = deps.waitMs ?? 50_000;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  /** Poll a job until it finishes or the wait runs out; agents call get_job for the rest. */
  async function waitFor(id: string, userId: number) {
    const until = Date.now() + waitMs;
    let j = await pollJob(ctx, id, userId);
    while (j && (j.status === "queued" || j.status === "running") && Date.now() < until) {
      await sleep(2_500);
      j = await pollJob(ctx, id, userId);
    }
    return j;
  }

  const podsOn = () => {
    if (!ctx.pods) throw new JobError(404, "GPU rental is not open yet");
    return ctx as PodCtx;
  };

  const tools: Tool[] = [
    {
      name: "get_account",
      title: "Account",
      description: "Credit balance in USD, holder tier and its perks (free daily outputs, limits), and where to deposit.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: (_a, who) => deps.account(who),
    },
    {
      name: "list_models",
      title: "Models",
      description: "Every model with its kind (image, video, 3d, audio), whether it runs now, and the JSON Schema of its input.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => ({ models: modelCatalogue(ctx) }),
    },
    {
      name: "estimate_price",
      title: "Estimate price",
      description: "The USD list price of one output for this model and input, without running it or charging anything.",
      inputSchema: {
        type: "object",
        properties: { model: { type: "string" }, input: { type: "object" } },
        required: ["model", "input"],
      },
      annotations: { readOnlyHint: true },
      run: async (a) => quote(str(a.model, "model"), a.input),
    },
    {
      name: "generate",
      title: "Generate",
      description:
        "Run a model (image, video, 3D or speech) and charge its price; a holder's free daily allowance is used first. " +
        "Waits up to about 50 s; if the job is still running, call get_job with its id. Results come back as signed download links. " +
        "Check the price with estimate_price and ask the user before spending more than they agreed to.",
      inputSchema: {
        type: "object",
        properties: {
          model: { type: "string", description: "A model id from list_models" },
          input: { type: "object", description: "Input matching that model's inputSchema" },
          useFree: { type: "boolean", default: true, description: "Use the free daily allowance when the model allows it" },
        },
        required: ["model", "input"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      run: async (a, who) => {
        const job = await createJob(ctx, who, str(a.model, "model"), a.input, a.useFree !== false);
        return (await waitFor(job.id, who.user.id)) ?? job;
      },
    },
    {
      name: "get_job",
      title: "Job",
      description: "Status, output and download links of one job. Waits up to about 50 s while it is still running.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      annotations: { readOnlyHint: true },
      run: async (a, who) => {
        const j = await waitFor(str(a.id, "id"), who.user.id);
        if (!j) throw new JobError(404, "job not found");
        return j;
      },
    },
    {
      name: "list_jobs",
      title: "Jobs",
      description: "This wallet's latest jobs, newest first.",
      inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 200, default: 20 } } },
      annotations: { readOnlyHint: true },
      run: async (a, who) => ({ jobs: await listJobs(ctx, who.user.id, Number(a.limit ?? 20) || 20) }),
    },
    {
      name: "list_characters",
      title: "Characters",
      description:
        "This wallet's trained characters and styles. A ready one is used with z-image-turbo: put its id in the input's " +
        "`character` (and optionally `strength`, 0.2 to 1.5) and write the prompt as usual; its trigger word is added for you. " +
        "Characters are created and trained on the website, not here.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async (_a, who) => ({
        characters: (await listCharacters(ctx, who.user.id)).map((c) => ({
          id: c.id, name: c.name, kind: c.kind, trigger: c.trigger, classWord: c.classWord, status: c.status, error: c.error, trainedAt: c.trainedAt,
        })),
      }),
    },
    {
      name: "get_receipt",
      title: "Receipt",
      description: "Onchain usage receipt of a finished job: the hourly Merkle root it was sealed in and the proof.",
      inputSchema: { type: "object", properties: { jobId: { type: "string" } }, required: ["jobId"] },
      annotations: { readOnlyHint: true },
      run: async (a, who) => {
        const p = await receiptProof(ctx.db, str(a.jobId, "jobId"), who.user.id);
        if (!p) throw new JobError(404, "no finished job with this id");
        return p;
      },
    },
    {
      name: "list_gpus",
      title: "Rentable GPUs",
      description: "GPUs that can be rented by the second: price per hour and whether each can start now.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      pods: true,
      run: async () => ({ gpus: await capacity(podsOn()) }),
    },
    {
      name: "rent_gpu",
      title: "Rent a GPU",
      description:
        "Start a GPU machine, billed per second from credits until stopped (it is stopped automatically before credits run out). " +
        "Always ask the user first. Returns the SSH command once it is running.",
      inputSchema: {
        type: "object",
        properties: {
          gpu: { type: "string", description: "A GPU id from list_gpus" },
          sshPublicKey: { type: "string" },
          image: { type: "string" },
          diskGb: { type: "integer" },
        },
        required: ["gpu", "sshPublicKey"],
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      pods: true,
      run: (a, who) => startPod(podsOn(), who, a),
    },
    {
      name: "get_gpu",
      title: "GPU machine",
      description: "State of a rented GPU: SSH command, minutes of credit left.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      annotations: { readOnlyHint: true },
      pods: true,
      run: async (a, who) => {
        const pc = podsOn();
        const r = await podRow(ctx.db, str(a.id, "id"), who.user.id);
        if (!r) throw new JobError(404, "not found");
        return podView(pc, r);
      },
    },
    {
      name: "stop_gpu",
      title: "Stop a GPU",
      description: "Stop a rented GPU now; billing ends and its disk is deleted.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      pods: true,
      run: async (a, who) => {
        const pc = podsOn();
        const r = await podRow(ctx.db, str(a.id, "id"), who.user.id);
        if (!r) throw new JobError(404, "not found");
        if (r.status === "starting" || r.status === "running") await stopPod(pc, r, "stopped by owner");
        return podView(pc, (await podRow(ctx.db, r.id))!, null);
      },
    },
  ];

  const visible = () => tools.filter((t) => !t.pods || ctx.pods);

  const ok = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
  const fail = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  async function callTool(params: Record<string, unknown>, who: Principal): Promise<ToolResult> {
    const tool = visible().find((t) => t.name === params.name);
    if (!tool) throw Object.assign(new Error(`unknown tool ${String(params.name)}`), { rpcCode: -32602 });
    const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
    try {
      const out = await tool.run(args, who);
      return { content: [{ type: "text", text: JSON.stringify(out, null, 2) }], structuredContent: out };
    } catch (e) {
      // Problems the agent can act on come back as tool errors, so the model sees them.
      let msg: string;
      if (e instanceof JobError) msg = e.message;
      else if (e instanceof InsufficientCredits) msg = `insufficient credits: needs $${usd(e.needed)}, has $${usd(e.available)}`;
      else {
        console.error(e);
        msg = "internal error";
      }
      return { content: [{ type: "text", text: msg }], isError: true };
    }
  }

  /** Handles one JSON-RPC message; returns null for notifications (answered with 202). */
  return async function handle(msg: Rpc | null, who: Principal): Promise<object | null> {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return fail(msg?.id, -32600, "invalid request");
    }
    if (msg.id === undefined) return null; // notification (e.g. notifications/initialized)
    const params = msg.params ?? {};
    switch (msg.method) {
      case "initialize": {
        const asked = String(params.protocolVersion ?? "");
        return ok(msg.id, {
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: `${brand.name.toLowerCase()}-gpu`, title: `${brand.name} GPU`, version: "1.0.0" },
          instructions:
            "Generate images, video, 3D models and speech on GPUs, paid from this wallet's credits. " +
            "Use estimate_price before generate and ask the user before any spend they have not approved. " +
            "Ask before rent_gpu, and stop machines that are no longer needed.",
        });
      }
      case "ping":
        return ok(msg.id, {});
      case "tools/list":
        return ok(msg.id, {
          tools: visible().map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
        });
      case "tools/call":
        try {
          return ok(msg.id, await callTool(params, who));
        } catch (e) {
          return fail(msg.id, (e as { rpcCode?: number }).rpcCode ?? -32603, (e as Error).message);
        }
      default:
        return fail(msg.id, -32601, `method not found: ${msg.method}`);
    }
  };
}
