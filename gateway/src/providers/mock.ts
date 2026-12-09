import { randomUUID } from "node:crypto";
import type { GpuProvider, ProviderStatus, SubmitMeta } from "./types.ts";

/** In-process provider for local development and tests. */
export class MockProvider implements GpuProvider {
  readonly name = "mock";
  jobs = new Map<string, ProviderStatus>();
  balance: number | null = 200;
  failNext = false;
  /** Tests set this to make some models unavailable; unset means every model runs. */
  supports?: (model: string) => boolean;

  /** Set to make the next job "produce" these output fields (e.g. image_base64). */
  nextOutput: Record<string, unknown> | null = null;

  async submit(model: string, input: Record<string, unknown>, _meta?: SubmitMeta): Promise<string> {
    const ref = randomUUID();
    this.jobs.set(
      ref,
      this.failNext
        ? { state: "failed", error: "mock failure" }
        : { state: "done", output: this.nextOutput ?? { model, input }, gpuMs: 1500 },
    );
    this.failNext = false;
    this.nextOutput = null;
    return ref;
  }
  async status(ref: string): Promise<ProviderStatus> {
    return this.jobs.get(ref) ?? { state: "failed", error: "unknown job" };
  }
  async cancel(ref: string): Promise<void> {
    this.jobs.set(ref, { state: "failed", error: "cancelled" });
  }
  async balanceUsd(): Promise<number | null> {
    return this.balance;
  }
}
