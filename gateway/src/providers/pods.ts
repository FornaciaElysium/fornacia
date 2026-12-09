/**
 * GPU pods (whole machines rented by the second) at the provider. The gateway owns billing,
 * limits and access; this layer only creates, reads and terminates pods.
 */
export interface PodSpec {
  name: string;
  /** Provider GPU type ids to try, in order (first with stock wins). */
  gpuTypeIds: string[];
  image: string;
  diskGb: number;
  env: Record<string, string>;
  ports: string[]; // e.g. "22/tcp", "8888/http"
}

export type PodState = "starting" | "running" | "exited" | "terminated" | "failed";

export interface PodInfo {
  ref: string;
  state: PodState;
  gpuTypeId: string;
  /** What the provider charges us per hour, USD. */
  costPerHr: number;
  /** Public SSH endpoint once running (direct TCP). */
  ssh: { host: string; port: number } | null;
  /** HTTPS URLs of the HTTP ports, by private port. */
  http: Record<number, string>;
}

export class NoCapacity extends Error {}

export interface PodProvider {
  readonly name: string;
  create(spec: PodSpec): Promise<PodInfo>;
  get(ref: string): Promise<PodInfo | null>;
  terminate(ref: string): Promise<void>;
  /** Every pod on the provider account (to find pods our database lost track of). */
  list(): Promise<{ ref: string; name: string }[]>;
  /** Current price per hour of the cheapest cloud with stock, by provider GPU type id (null = none free). */
  prices(): Promise<Map<string, number | null>>;
}

const REST = "https://api.runpod.io";
const GRAPHQL = "https://api.runpod.io/graphql";

/** Secure cloud runs in vetted data centres; community cloud on third-party hosts. Secure is tried first. */
type Cloud = "SECURE" | "COMMUNITY";
const CLOUDS: Cloud[] = ["SECURE", "COMMUNITY"];

interface Offer {
  stockStatus?: string | null;
  uninterruptablePrice?: number | null;
}
const inStock = (o: Offer | null | undefined): number | null =>
  o?.stockStatus && o.uninterruptablePrice ? Number(o.uninterruptablePrice) : null;

interface RunPodPod {
  id: string;
  name?: string;
  status?: string;
  cost?: number;
  gpu?: { id?: string };
  ports?: string[];
  runtime?: { uptime?: number; ports?: { ip?: string; public?: number; private?: number; type?: string }[] } | null;
}

export class RunPodPods implements PodProvider {
  readonly name = "runpod";
  private priceCache: { at: number; v: Map<string, number | null> } | null = null;
  /** Clouds that had stock at the last price check, by GPU type id. */
  private stock = new Map<string, Cloud[]>();

  constructor(
    private apiKey: string,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchFn(REST + path, {
      method,
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) {
      const err = new Error(`runpod ${method} ${path.split("?")[0]}: ${res.status} ${text.slice(0, 300)}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  static toInfo(p: RunPodPod): PodInfo {
    const s = (p.status ?? "").toLowerCase();
    const up = (p.runtime?.uptime ?? 0) > 0;
    const state: PodState =
      s === "running" ? (up ? "running" : "starting") : s === "exited" || s === "stopped" ? "exited" : s === "terminated" ? "terminated" : s === "error" || s === "failed" ? "failed" : "starting";
    const sshPort = p.runtime?.ports?.find((x) => x.private === 22 && x.type === "tcp" && x.ip && x.public);
    const http: Record<number, string> = {};
    for (const port of p.ports ?? []) {
      const [num, proto] = port.split("/");
      if (proto === "http") http[Number(num)] = `https://${p.id}-${num}.proxy.runpod.net`;
    }
    return {
      ref: p.id,
      state,
      gpuTypeId: p.gpu?.id ?? "",
      costPerHr: Number(p.cost ?? 0),
      ssh: sshPort ? { host: sshPort.ip!, port: sshPort.public! } : null,
      http,
    };
  }

  async create(spec: PodSpec): Promise<PodInfo> {
    let last: unknown = null;
    // every (type, cloud) pair in order; clouds seen with stock at the last price check go first
    const attempts = spec.gpuTypeIds.flatMap((gpuId) => {
      const seen = this.stock.get(gpuId) ?? [];
      return [...seen, ...CLOUDS.filter((c) => !seen.includes(c))].map((cloud) => ({ gpuId, cloud }));
    });
    for (const { gpuId, cloud } of attempts) {
      try {
        const p = await this.req<RunPodPod>("POST", "/v2/pods", {
          name: spec.name,
          image: spec.image,
          startSsh: true,
          cloud,
          disk: spec.diskGb,
          ports: spec.ports,
          env: spec.env,
          // A floor, not a list: allowedCudaVersions matches exactly and would skip hosts on newer drivers.
          gpu: { id: gpuId, count: 1, minCudaVersion: "12.8" },
        });
        return RunPodPods.toInfo({ ...p, gpu: p.gpu ?? { id: gpuId } });
      } catch (e) {
        last = e;
        const status = (e as { status?: number }).status ?? 0;
        if (status === 401 || status === 403) throw e;
        // A timeout or server error may still have created the pod: never start a second one.
        const made = (await this.list().catch(() => [])).find((p) => p.name === spec.name);
        if (made) {
          const info = await this.get(made.ref).catch(() => null);
          if (info) return info;
        }
        // otherwise it was a stock problem for this type and cloud: try the next
      }
    }
    this.priceCache = null; // stock changed under us: the next capacity check reads it fresh
    throw new NoCapacity(`no capacity: ${String((last as Error)?.message ?? last).slice(0, 200)}`);
  }

  async list(): Promise<{ ref: string; name: string }[]> {
    const body = await this.req<RunPodPod[] | { pods?: RunPodPod[] }>("GET", "/v2/pods");
    const pods = Array.isArray(body) ? body : (body?.pods ?? []);
    return pods.map((p) => ({ ref: p.id, name: p.name ?? "" }));
  }

  async get(ref: string): Promise<PodInfo | null> {
    try {
      return RunPodPods.toInfo(await this.req<RunPodPod>("GET", `/v2/pods/${encodeURIComponent(ref)}`));
    } catch (e) {
      if ((e as { status?: number }).status === 404) return null;
      throw e;
    }
  }

  async terminate(ref: string): Promise<void> {
    try {
      await this.req("DELETE", `/v2/pods/${encodeURIComponent(ref)}`);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e; // already gone is fine
    }
  }

  /**
   * Price of each GPU type that has machines free right now, secure cloud first, community cloud
   * when secure is sold out. The REST catalogue lists a price even when nothing is in stock, so
   * stock comes from the GraphQL lowestPrice query.
   */
  async prices(): Promise<Map<string, number | null>> {
    if (this.priceCache && Date.now() - this.priceCache.at < 2 * 60_000) return this.priceCache.v;
    const offer = "{ stockStatus uninterruptablePrice }";
    const res = await this.fetchFn(GRAPHQL, {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        query: `query { gpuTypes { id secure: lowestPrice(input: { gpuCount: 1, secureCloud: true }) ${offer} community: lowestPrice(input: { gpuCount: 1, secureCloud: false }) ${offer} } }`,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`runpod graphql: ${res.status}`);
    const body = (await res.json()) as { data?: { gpuTypes?: { id: string; secure?: Offer | null; community?: Offer | null }[] } };
    const v = new Map<string, number | null>();
    const stock = new Map<string, Cloud[]>();
    for (const g of body.data?.gpuTypes ?? []) {
      const secure = inStock(g.secure);
      const community = inStock(g.community);
      v.set(g.id, secure ?? community);
      stock.set(g.id, [...(secure != null ? ["SECURE" as const] : []), ...(community != null ? ["COMMUNITY" as const] : [])]);
    }
    if (!v.size) throw new Error("runpod graphql: no gpu types");
    this.priceCache = { at: Date.now(), v };
    this.stock = stock;
    return v;
  }
}

/** In-memory pods for tests and local development. */
export class MockPods implements PodProvider {
  readonly name = "mock";
  pods = new Map<string, PodInfo & { spec: PodSpec }>();
  priceTable = new Map<string, number | null>();
  noStock = new Set<string>();
  private n = 0;

  async create(spec: PodSpec): Promise<PodInfo> {
    const gpuId = spec.gpuTypeIds.find((g) => !this.noStock.has(g));
    if (!gpuId) throw new NoCapacity("no capacity");
    const ref = `mockpod${++this.n}`;
    const info: PodInfo = { ref, state: "starting", gpuTypeId: gpuId, costPerHr: this.priceTable.get(gpuId) ?? 0.5, ssh: null, http: { 8888: `https://${ref}-8888.proxy.test` } };
    this.pods.set(ref, { ...info, spec });
    return info;
  }

  async get(ref: string): Promise<PodInfo | null> {
    return this.pods.get(ref) ?? null;
  }

  async terminate(ref: string): Promise<void> {
    const p = this.pods.get(ref);
    if (p) p.state = "terminated";
  }

  async list(): Promise<{ ref: string; name: string }[]> {
    return [...this.pods.values()].filter((p) => p.state !== "terminated").map((p) => ({ ref: p.ref, name: p.spec.name }));
  }

  async prices(): Promise<Map<string, number | null>> {
    return this.priceTable;
  }

  /** test helper */
  setRunning(ref: string) {
    const p = this.pods.get(ref)!;
    p.state = "running";
    p.ssh = { host: "203.0.113.7", port: 40022 };
  }
}
