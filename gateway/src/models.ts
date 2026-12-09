import { z } from "zod";
import { isPublicHttpsUrl, MAX_URL_LENGTH } from "./urls.ts";

/**
 * Phase-1 catalogue: open-weight models we host ourselves on serverless GPUs.
 * Prices are per output in micro-USD of list price and are our own; tune them after
 * measuring real GPU seconds per output.
 */
export interface ModelSpec {
  id: string;
  kind: "image" | "video" | "3d" | "audio";
  title: string;
  license: string;
  input: z.ZodType<Record<string, unknown>>;
  priceMicro: (input: Record<string, unknown>) => bigint;
  freeEligible: boolean;
  /** ISO date: until then only tiers with earlyAccess may use the model. */
  earlyAccessUntil?: string;
  /** How long a job may take, queue included, before it fails and is refunded (default 30 minutes). */
  runTimeoutMs?: number;
}

/** A character (see characters.ts) by id. */
export const CHARACTER_ID_RE = /^ch_[0-9a-f]{24}$/;
/** What a subject is, in a word or three: lower-case letters, spaces and hyphens. */
export const CLASS_WORD_RE = /^[a-z][a-z -]{1,28}[a-z]$/;

const prompt = z.string().min(1).max(2000);
const seed = z.number().int().min(0).max(2 ** 31 - 1).optional();
/** A public https URL for a worker to download (the worker checks again, with the resolved address pinned). */
const publicUrl = z.string().max(MAX_URL_LENGTH).url().startsWith("https://").refine(isPublicHttpsUrl, "must be a public https URL");

export const models: ModelSpec[] = [
  {
    id: "flux-schnell",
    kind: "image",
    title: "FLUX.1 schnell",
    license: "Apache-2.0",
    input: z.object({
      prompt,
      width: z.number().int().min(256).max(1536).default(1024),
      height: z.number().int().min(256).max(1536).default(1024),
      seed,
    }),
    // Measured on RunPod (A40, 2026-12-09): 5-6 s of GPU per 1 MP image, ~8 s at 1.5 MP, 19 s cold
    // start. A lone job bills about 30 s ($0.010 on A40, up to $0.016 on L40S); back-to-back about 7 s.
    priceMicro: (i) => (Number(i.width) * Number(i.height) > 1024 * 1024 ? 16_000n : 12_000n),
    freeEligible: true,
  },
  {
    id: "z-image-turbo",
    kind: "image",
    title: "Z-Image Turbo",
    license: "Apache-2.0",
    // Measured on RunPod (A40, 2026-12-08): ~9.6 s of GPU per ~1 MP image, 19 s cold start.
    // A lone job bills about 30 s ($0.010); back-to-back jobs about 10 s ($0.0033).
    input: z.object({
      prompt,
      aspect: z.enum(["1:1", "16:9", "9:16", "4:3", "3:4"]).default("1:1"),
      seed,
      // one of your trained characters, and how strongly to apply it
      character: z.string().regex(CHARACTER_ID_RE, "must be a character id (ch_…)").optional(),
      strength: z.number().min(0.2).max(1.5).default(1),
    }),
    // A character adds a LoRA download (cached per worker) and a load and unload around the image.
    priceMicro: (i) => (i.character ? 15_000n : 10_000n),
    freeEligible: true,
  },
  {
    id: "wan-video-small",
    kind: "video",
    title: "Wan 2.1 (1.3B), 480p",
    license: "Apache-2.0",
    input: z.object({
      prompt,
      seconds: z.number().int().min(2).max(5).default(5),
      aspect: z.enum(["16:9", "9:16"]).default("16:9"),
      seed,
    }),
    // Per second of video. Measured on RunPod (RTX 4090, 2026-12-08): 2 s took 61 s of GPU,
    // 5 s took 168 s, i.e. about $0.027 and $0.060 with start-up and idle time included.
    priceMicro: (i) => 30_000n * BigInt(Number(i.seconds)),
    freeEligible: false,
  },
  {
    id: "trellis-3d",
    kind: "3d",
    title: "TRELLIS image-to-3D",
    license: "MIT",
    // imageUrl: public https only (the worker refuses anything else, so fail before any GPU time)
    input: z.object({ imageUrl: publicUrl, seed }),
    // Measured on RunPod (RTX 4090, 2026-12-08): 23-30 s of GPU per model, plus ~76 s to load
    // the pipeline on a cold worker. A lone job bills about $0.035, back-to-back jobs about $0.008.
    // Priced at $0.08 (was $0.05): most jobs still land on a cold worker (up to ~$0.05 on the 48 GB
    // pools), and failed jobs are refunded after they have used GPU time.
    priceMicro: () => 80_000n,
    freeEligible: false,
  },
  {
    id: "chatterbox-tts",
    kind: "audio",
    title: "Chatterbox TTS",
    license: "MIT",
    // voiceUrl: public https only (the worker refuses anything else, so fail before any GPU time)
    input: z.object({ text: z.string().min(1).max(5000), voiceUrl: publicUrl.optional() }),
    // per started 1,000 characters. Measured 2026-12-08: ~26 s of GPU per 1,000 chars,
    // $0.004-0.012 depending on the GPU RunPod assigns, so $0.02 keeps a margin on all of them.
    priceMicro: (i) => 20_000n * BigInt(Math.ceil(String(i.text).length / 1000)),
    freeEligible: true,
  },
];

export const modelById = new Map(models.map((m) => [m.id, m]));

/**
 * Training a character. Internal: not in the catalogue and not accepted by /v1/generate, MCP or
 * x402; only characters.ts starts it, with images it stored itself. The price is per training.
 */
export const TRAIN_MODEL_ID = "character-train";
export const trainSpec: ModelSpec = {
  id: TRAIN_MODEL_ID,
  kind: "image",
  title: "Character training",
  license: "Apache-2.0",
  input: z.object({
    images: z.array(z.string().url().startsWith("https://")).min(5).max(30),
    trigger: z.string().regex(/^[a-z][a-z0-9]{5,15}$/),
    kind: z.enum(["subject", "style"]),
    classWord: z.string().regex(CLASS_WORD_RE).optional(),
    steps: z.number().int().min(500).max(3000),
  }),
  priceMicro: () => 2_000_000n, // set from the measured training cost before launch
  freeEligible: false,
  runTimeoutMs: 120 * 60_000,
};

/** Every model a job may run: the public catalogue plus internal ones. */
export const specOf = (id: string): ModelSpec | undefined => modelById.get(id) ?? (id === TRAIN_MODEL_ID ? trainSpec : undefined);
