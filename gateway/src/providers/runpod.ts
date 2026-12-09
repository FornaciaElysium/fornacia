import type { GpuProvider, ProviderStatus, SubmitMeta } from "./types.ts";

/**
 * RunPod Serverless adapter. Each model runs on its own endpoint (our worker image).
 * Docs: POST /v2/{endpoint}/run, GET /v2/{endpoint}/status/{id}, POST /v2/{endpoint}/cancel/{id}.
 */
export class RunPodProvider implements GpuProvider {
  readonly name = "runpod";
  constructor(
    private apiKey: string,
    private endpoints: Record<string, string>,
    private fetchFn: typeof fetch = fetch,
    private base = "https://api.runpod.ai/v2",
  ) {}

  supports(model: string): boolean {
    return Boolean(this.endpoints[model]);
  }

  private headers() {
    return { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" };
  }

  async submit(model: string, input: Record<string, unknown>, meta: SubmitMeta): Promise<string> {
    const endpoint = this.endpoints[model];
    if (!endpoint) throw new Error(`no RunPod endpoint configured for ${model}`);
    const res = await this.fetchFn(`${this.base}/${endpoint}/run`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ input: { model, ...input, _job: { id: meta.jobId, upload: meta.upload } } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`runpod submit ${res.status}: ${await res.text()}`);
    const body = (await res.json()) as { id: string };
    return `${endpoint}:${body.id}`;
  }

  async status(ref: string): Promise<ProviderStatus> {
    const [endpoint, id] = ref.split(":");
    const res = await this.fetchFn(`${this.base}/${endpoint}/status/${id}`, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`runpod status ${res.status}`);
    const b = (await res.json()) as { status: string; output?: unknown; error?: string; executionTime?: number };
    switch (b.status) {
      case "IN_QUEUE":
        return { state: "queued" };
      case "IN_PROGRESS":
        return { state: "running" };
      case "COMPLETED":
        return { state: "done", output: b.output, gpuMs: b.executionTime };
      default: // FAILED | CANCELLED | TIMED_OUT
        return { state: "failed", error: publicError(b.error, b.status), gpuMs: b.executionTime };
    }
  }

  async cancel(ref: string): Promise<void> {
    const [endpoint, id] = ref.split(":");
    await this.fetchFn(`${this.base}/${endpoint}/cancel/${id}`, { method: "POST", headers: this.headers(), signal: AbortSignal.timeout(20_000) });
  }

  async balanceUsd(): Promise<number | null> {
    const res = await this.fetchFn("https://api.runpod.io/graphql", {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ query: "query { myself { clientBalance } }" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const b = (await res.json()) as { data?: { myself?: { clientBalance?: number } } };
    return b.data?.myself?.clientBalance ?? null;
  }
}

/**
 * Error text that is safe to show users: RunPod may wrap an exception as JSON with a traceback.
 * Keep only the message, one line, at most 200 characters.
 */
export function publicError(raw: unknown, status: string): string {
  if (raw == null || raw === "") return status === "TIMED_OUT" ? "timed out" : status === "CANCELLED" ? "cancelled" : "failed";
  let msg = String(raw);
  try {
    const j = JSON.parse(msg) as { error_message?: string; error?: string };
    if (j && typeof j === "object") msg = j.error_message ?? j.error ?? "failed";
  } catch {
    /* plain text */
  }
  if (/Traceback|File "/.test(msg)) msg = "internal error";
  return msg.split("\n")[0]!.slice(0, 200);
}
