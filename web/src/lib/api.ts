import { API_URL } from "./config";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TOKEN_KEY = "fx.session";
/** Fired on window whenever this tab changes the token (the `storage` event covers other tabs). */
export const SESSION_EVENT = "fx-session";
export const session = {
  get: () => (typeof localStorage === "undefined" ? null : localStorage.getItem(TOKEN_KEY)),
  set: (t: string | null) => {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
    window.dispatchEvent(new Event(SESSION_EVENT));
  },
};

async function call<T>(method: string, path: string, body?: unknown, auth = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const t = session.get();
  if (auth && t) headers.authorization = `Bearer ${t}`;
  const res = await fetch(`${API_URL}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    // An expired session signs out everywhere, but a late answer to a request made with an older
    // token must not sign out the session that replaced it.
    if (res.status === 401 && auth && t && session.get() === t) session.set(null);
    throw new ApiError(res.status, typeof data.error === "string" ? data.error : `request failed (${res.status})`);
  }
  return data;
}

/** A signed-in multipart upload (pictures). Same error handling as call(). */
async function callForm<T>(path: string, form: FormData): Promise<T> {
  const t = session.get();
  const res = await fetch(`${API_URL}${path}`, { method: "POST", headers: t ? { authorization: `Bearer ${t}` } : {}, body: form });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    if (res.status === 401 && t && session.get() === t) session.set(null);
    throw new ApiError(res.status, typeof data.error === "string" ? data.error : `request failed (${res.status})`);
  }
  return data;
}

/** Only http(s) URLs from the API ever reach an href or src: never javascript:, data: or the like. */
export function safeUrl(u: unknown): string | undefined {
  if (typeof u !== "string") return undefined;
  try {
    const p = new URL(u, window.location.origin);
    return p.protocol === "https:" || p.protocol === "http:" ? p.href : undefined;
  } catch {
    return undefined;
  }
}

// ---- public data
export type ModelKind = "image" | "video" | "3d" | "audio";
export interface SchemaProp {
  type?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  enum?: string[];
  maxLength?: number;
}
export interface Model {
  id: string;
  kind: ModelKind;
  title: string;
  license: string;
  freeForHolders: boolean;
  available: boolean;
  inputSchema: { properties: Record<string, SchemaProp>; required?: string[] };
}
export interface Pricing {
  unit: string;
  depositBonusBps: number;
  tokenPaymentBonusBps: number;
  examples: { model: string; fromUsd: string | null }[];
}
export interface Stats {
  generatedAt: string;
  outputs: { total: number; last24h: number; free: number; paidUsd: string; byModel: Record<string, number> };
  gpuRental: { machines: number; hours: string; billedUsd: string };
  wallets: number;
  burned: { batches: number; tokens: string; lastTx: string | null };
  receipts: { roots: number; jobsSealed: number; last: unknown };
  earn: unknown;
  chain: { chainId: number; contracts: Record<string, string | null> };
}
export interface TierPerks {
  id: string;
  title: string;
  freeDailyUsd: string;
  requestsPerMinute: number;
  concurrentJobs: number;
  priority: boolean;
  gpuClasses: string[];
  earlyAccess: boolean;
}
export interface Tiers {
  basis: string;
  priceUsd: string | null;
  computedAt: string | null;
  tiers: { id: string; title: string; usd: number; tokens: string | null; perks: TierPerks }[];
}
export interface Gpu {
  id: string;
  title: string;
  vramGb: number;
  class: string;
  priceUsdHr: string;
}
export interface X402Status {
  enabled: boolean;
  payTo?: string;
  networks?: { network: string; name: string; scheme: string; asset: string; relayer: string; relayerGasHype: string | null; paused: boolean }[];
}

// ---- account data
export interface Account {
  wallet: string;
  balanceUsd: string;
  tokenBackedUsd: string;
  gpuYieldUsd: string;
  /** Bonus credit from contest prizes. */
  bonusUsd?: string;
  stakedTokens: string;
  tier: { tier: string; title: string; heldTokens: string; perks: TierPerks; next: { tier: string; tokensMore: string } | null };
  deposit: { contract: string | null; account: string; chainId: number };
  /** May moderate the gallery. */
  admin?: boolean;
}

// ---- gallery and contest
export interface GalleryEntry {
  id: string;
  model: string;
  kind: "image" | "video";
  url: string;
  prompt: string | null;
  author: string;
  likes: number;
  votes: number;
  week: number;
  createdAt: string;
  liked?: boolean;
  mine?: boolean;
  hidden?: boolean;
  reports?: number;
  reasons?: string[];
}
export interface ContestWinner {
  rank: number;
  id: string;
  author: string;
  model: string;
  kind: string;
  votes: number;
  prizeUsd: string;
  url: string;
}
export interface Contest {
  week: number;
  startsAt: string;
  endsAt: string;
  settleDelayHours: number;
  prizesUsd: string[];
  minVotes: number;
  leaders: GalleryEntry[];
  results: { week: number; startsAt: string; winners: ContestWinner[] }[];
}
export type CharacterStatus = "draft" | "training" | "ready" | "failed";
export interface Character {
  id: string;
  name: string;
  kind: "subject" | "style";
  trigger: string;
  /** What a subject is ("woman", "copper robot"); null for a style. */
  classWord: string | null;
  status: CharacterStatus;
  images: { name: string; url: string }[];
  imageCount: number;
  previewUrl: string | null;
  error: string | null;
  trainingJob: string | null;
  createdAt: string;
  trainedAt: string | null;
}
export interface LikeState {
  likes: number;
  votes: number;
  liked: boolean;
}
export interface JobFile {
  name: string;
  bytes?: number;
  url: string;
  contentType?: string;
}
export interface Job {
  id: string;
  model: string;
  status: string; // queued | running | done | failed
  costMicro: string;
  paidWith: string;
  output: unknown;
  files: JobFile[];
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}
export interface ApiKey {
  id: number;
  label: string;
  prefix: string;
  dailyCapUsd: string | null;
  revoked: boolean;
}

export const api = {
  models: () => call<{ models: Model[] }>("GET", "/v1/models").then((r) => r.models),
  pricing: () => call<Pricing>("GET", "/v1/pricing"),
  stats: () => call<Stats>("GET", "/v1/stats"),
  tiers: () => call<Tiers>("GET", "/v1/tiers"),
  gpus: () => call<{ open: boolean; gpus: Gpu[] }>("GET", "/v1/gpus"),
  x402: () => call<X402Status>("GET", "/x402"),
  quote: (model: string, input: unknown) => call<{ model: string; priceUsd: string; freeEligible: boolean }>("POST", "/v1/quote", { model, input }),

  nonce: () => call<{ nonce: string; domain: string; chainId: number; statement: string }>("POST", "/v1/auth/nonce"),
  verify: (message: string, signature: string) => call<{ token: string; wallet: string }>("POST", "/v1/auth/verify", { message, signature }),

  me: () => call<Account>("GET", "/v1/me", undefined, true),
  generate: (model: string, input: unknown, useFree = true) => call<Job>("POST", "/v1/generate", { model, input, useFree }, true),
  jobs: (limit = 50) => call<{ jobs: Job[] }>("GET", `/v1/jobs?limit=${limit}`, undefined, true).then((r) => r.jobs),
  job: (id: string) => call<Job>("GET", `/v1/jobs/${encodeURIComponent(id)}`, undefined, true),
  keys: () => call<{ keys: ApiKey[] }>("GET", "/v1/keys", undefined, true).then((r) => r.keys),
  createKey: (label: string, dailyCapUsd?: number) => call<{ id: number; key: string }>("POST", "/v1/keys", { label, dailyCapUsd }, true),
  revokeKey: (id: number) => call<Record<string, never>>("DELETE", `/v1/keys/${id}`, undefined, true),
  logout: () => call<Record<string, never>>("POST", "/v1/auth/logout", undefined, true),
  logoutAll: () => call<{ ended: number }>("POST", "/v1/auth/logout-all", undefined, true),
  earn: (wallet: string) => call<EarnStatus>("GET", `/v1/earn/${encodeURIComponent(wallet)}`),
  capacity: () => call<{ gpus: GpuCapacity[]; images: string[] }>("GET", "/v1/capacity"),
  pods: () => call<{ pods: Pod[] }>("GET", "/v1/pods", undefined, true).then((r) => r.pods),
  startPod: (gpu: string, sshPublicKey: string, diskGb: number) => call<Pod>("POST", "/v1/pods", { gpu, sshPublicKey, diskGb, image: "pytorch" }, true),
  stopPod: (id: string) => call<Pod>("DELETE", `/v1/pods/${encodeURIComponent(id)}`, undefined, true),
  gallery: (sort: "top" | "new", cursor?: string | null, week?: number) => {
    const q = new URLSearchParams({ sort, limit: "24" });
    if (cursor) q.set("cursor", cursor);
    if (week != null) q.set("week", String(week));
    return call<{ entries: GalleryEntry[]; next: string | null }>("GET", `/v1/gallery?${q}`, undefined, true);
  },
  contest: () => call<Contest>("GET", "/v1/contest"),
  galleryMine: () => call<{ entries: GalleryEntry[] }>("GET", "/v1/gallery/mine", undefined, true).then((r) => r.entries),
  publish: (jobId: string, showPrompt: boolean) => call<GalleryEntry>("POST", `/v1/gallery/${encodeURIComponent(jobId)}`, { showPrompt }, true),
  unpublish: (jobId: string) => call<Record<string, never>>("DELETE", `/v1/gallery/${encodeURIComponent(jobId)}`, undefined, true),
  like: (jobId: string, on: boolean) => call<LikeState>(on ? "POST" : "DELETE", `/v1/gallery/${encodeURIComponent(jobId)}/like`, on ? {} : undefined, true),
  report: (jobId: string, reason: string) => call<{ hidden: boolean }>("POST", `/v1/gallery/${encodeURIComponent(jobId)}/report`, { reason }, true),
  reviewQueue: () => call<{ entries: GalleryEntry[] }>("GET", "/v1/gallery/review", undefined, true).then((r) => r.entries),
  moderate: (jobId: string, hidden: boolean) => call<{ hidden: boolean }>("POST", `/v1/gallery/${encodeURIComponent(jobId)}/moderate`, { hidden }, true),
  characters: () => call<{ characters: Character[]; trainPriceUsd: string }>("GET", "/v1/characters", undefined, true),
  createCharacter: (name: string, kind: "subject" | "style", classWord?: string) =>
    call<Character>("POST", "/v1/characters", { name, kind, ...(kind === "subject" ? { classWord } : {}), consent: true }, true),
  addCharacterImages: (id: string, files: Blob[]) => {
    const f = new FormData();
    files.forEach((b, i) => f.append("images", b, `${i}.jpg`));
    return callForm<Character>(`/v1/characters/${encodeURIComponent(id)}/images`, f);
  },
  removeCharacterImage: (id: string, name: string) => call<Character>("DELETE", `/v1/characters/${encodeURIComponent(id)}/images/${encodeURIComponent(name)}`, undefined, true),
  trainCharacter: (id: string) => call<Character>("POST", `/v1/characters/${encodeURIComponent(id)}/train`, {}, true),
  deleteCharacter: (id: string) => call<null>("DELETE", `/v1/characters/${encodeURIComponent(id)}`, undefined, true),
};

export interface GpuCapacity {
  id: string;
  title: string;
  vramGb: number;
  class: string;
  priceUsdHr: string;
  available: boolean;
  hoursLeft: number;
}
export interface Pod {
  id: string;
  gpu: string;
  title: string;
  status: string; // starting | running | stopping | terminated | failed
  priceUsdHr: string;
  billedUsd: string;
  minutesLeft: number | null;
  ssh: string | null;
  jupyter: { url: string; password: string | null } | null;
  endReason: string | null;
  createdAt: string;
  endedAt: string | null;
}

export interface EarnStatus {
  contract: string;
  epoch: number;
  cumulativeWei: string;
  claimedWei: string;
  claimableWei: string;
  proof: string[];
}

/** "$0.012" for small amounts, "$1,234.50" for large ones. */
export function usd(v: string | number | null | undefined, digits?: number) {
  if (v == null || v === "") return "—";
  const n = typeof v === "string" ? Number(v) : v;
  if (!Number.isFinite(n)) return "—";
  const d = digits ?? (n !== 0 && Math.abs(n) < 0.1 ? 3 : 2);
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
