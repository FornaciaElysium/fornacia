export type JobState = "queued" | "running" | "done" | "failed";

export interface ProviderStatus {
  state: JobState;
  output?: unknown;
  error?: string;
  gpuMs?: number;
}

export interface SubmitMeta {
  jobId: string;
  upload?: { url: string; token: string };
}

export interface GpuProvider {
  readonly name: string;
  /** `meta.upload` lets a worker PUT large results straight to the gateway. */
  submit(model: string, input: Record<string, unknown>, meta: SubmitMeta): Promise<string>;
  status(ref: string): Promise<ProviderStatus>;
  cancel(ref: string): Promise<void>;
  /** Prepaid balance left at the provider, in USD, if the provider exposes it. */
  balanceUsd(): Promise<number | null>;
  /** Whether this model can run here at all (e.g. RunPod: an endpoint is configured). Absent = all. */
  supports?(model: string): boolean;
}
