import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config.ts";

/**
 * Job outputs live on local disk under FILES_DIR/<jobId>/<name>. They are served through
 * signed links that expire, so a result is private unless its owner shares the link.
 * Workers either return small results as `<key>_base64` fields (extracted here), or upload
 * large ones straight to the gateway with a per-job token.
 */

export interface StoredFile {
  name: string;
  bytes: number;
  contentType: string;
}

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const JOB_RE = /^0x[0-9a-f]{64}$/;

export const validName = (n: string) => NAME_RE.test(n) && !n.includes("..");
export const validJobId = (id: string) => JOB_RE.test(id);

const hmac = (cfg: Config, msg: string) => createHmac("sha256", cfg.FILE_SECRET).update(msg).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function uploadToken(cfg: Config, jobId: string): string {
  return hmac(cfg, `upload:${jobId}`);
}
export function checkUploadToken(cfg: Config, jobId: string, token: string): boolean {
  return safeEqual(uploadToken(cfg, jobId), token);
}

export function signedPath(cfg: Config, jobId: string, name: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const exp = nowSec + cfg.FILE_LINK_TTL_SEC;
  return `/v1/files/${jobId}/${name}?exp=${exp}&sig=${hmac(cfg, `file:${jobId}/${name}:${exp}`)}`;
}
export function checkSignature(cfg: Config, jobId: string, name: string, exp: string, sig: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  const e = Number(exp);
  if (!Number.isInteger(e) || e < nowSec) return false;
  return safeEqual(hmac(cfg, `file:${jobId}/${name}:${e}`), sig);
}

/** Recognise the formats our workers produce from their first bytes. */
export function sniff(b: Buffer): { ext: string; contentType: string } {
  const ascii = (s: number, e: number) => b.subarray(s, e).toString("latin1");
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG") return { ext: "png", contentType: "image/png" };
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", contentType: "image/jpeg" };
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: "webp", contentType: "image/webp" };
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return { ext: "wav", contentType: "audio/wav" };
  if (b.length >= 4 && ascii(0, 4) === "fLaC") return { ext: "flac", contentType: "audio/flac" };
  if (b.length >= 4 && ascii(0, 4) === "OggS") return { ext: "ogg", contentType: "audio/ogg" };
  if (b.length >= 3 && (ascii(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0))) return { ext: "mp3", contentType: "audio/mpeg" };
  if (b.length >= 12 && ascii(4, 8) === "ftyp") return { ext: "mp4", contentType: "video/mp4" };
  if (b.length >= 4 && ascii(0, 4) === "glTF") return { ext: "glb", contentType: "model/gltf-binary" };
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { ext: "webm", contentType: "video/webm" };
  return { ext: "bin", contentType: "application/octet-stream" };
}

export function contentTypeOf(name: string): string {
  const ext = name.split(".").pop() ?? "";
  const map: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", webp: "image/webp", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg",
    mp3: "audio/mpeg", mp4: "video/mp4", webm: "video/webm", glb: "model/gltf-binary", ply: "application/octet-stream",
    json: "application/json",
  };
  return map[ext] ?? "application/octet-stream";
}

export const jobDir = (cfg: Config, jobId: string) => join(cfg.FILES_DIR, jobId);

export async function saveFile(cfg: Config, jobId: string, name: string, data: Buffer): Promise<StoredFile> {
  if (!validJobId(jobId) || !validName(name)) throw new Error("bad file name");
  const dir = jobDir(cfg, jobId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, name), data);
  return { name, bytes: data.length, contentType: contentTypeOf(name) };
}

export async function listFiles(cfg: Config, jobId: string): Promise<StoredFile[]> {
  if (!validJobId(jobId)) return [];
  const dir = jobDir(cfg, jobId);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: StoredFile[] = [];
  for (const n of names.sort()) {
    if (!validName(n)) continue;
    const s = await stat(join(dir, n));
    if (s.isFile()) out.push({ name: n, bytes: s.size, contentType: contentTypeOf(n) });
  }
  return out;
}

/**
 * Move every `<key>_base64` field of a worker's output to disk. Returns the output without
 * the big strings, plus the files (including any the worker uploaded directly).
 */
export async function extractOutput(cfg: Config, jobId: string, output: unknown): Promise<{ meta: Record<string, unknown>; files: StoredFile[] }> {
  const meta: Record<string, unknown> = {};
  if (output && typeof output === "object" && !Array.isArray(output)) {
    for (const [k, v] of Object.entries(output as Record<string, unknown>)) {
      if (k.endsWith("_base64") && typeof v === "string") {
        const data = Buffer.from(v, "base64");
        const { ext } = sniff(data);
        // always a valid file name (NAME_RE): starts with a letter or digit, at most 50 + 5 characters
        const base =
          k.slice(0, -"_base64".length).toLowerCase().replace(/[^a-z0-9_-]/g, "").replace(/^[^a-z0-9]+/, "").slice(0, 50) || "output";
        await saveFile(cfg, jobId, `${base}.${ext}`, data);
      } else {
        meta[k] = v;
      }
    }
  } else if (output != null) {
    meta.value = output;
  }
  return { meta, files: await listFiles(cfg, jobId) };
}

/** Delete outputs of jobs older than the retention window. Returns how many job folders went. */
export async function pruneFiles(cfg: Config, isExpired: (jobId: string) => Promise<boolean>): Promise<number> {
  let names: string[];
  try {
    names = await readdir(cfg.FILES_DIR);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const n of names) {
    if (!validJobId(n)) continue;
    if (await isExpired(n)) {
      await rm(jobDir(cfg, n), { recursive: true, force: true });
      removed++;
    }
  }
  return removed;
}
