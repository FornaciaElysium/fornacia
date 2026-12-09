import { createHash, randomBytes } from "node:crypto";
import { generateSiweNonce, parseSiweMessage, validateSiweMessage } from "viem/siwe";
import type { Address, Hex } from "viem";
import { brand } from "./brand.ts";
import type { Config } from "./config.ts";
import { big, type Db, type Queryable } from "./db.ts";
import { ensureUser, type User } from "./ledger.ts";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Checks a signature for an address: EOA or smart wallet (ERC-1271 / ERC-6492) in production. */
export type SignatureVerifier = (args: { address: Address; message: string; signature: Hex }) => Promise<boolean>;

export class AuthError extends Error {}

export async function issueNonce(db: Db): Promise<string> {
  const nonce = generateSiweNonce();
  await db.query(`DELETE FROM nonces WHERE expires_at < now()`);
  await db.query(`INSERT INTO nonces (nonce, expires_at) VALUES ($1, now() + interval '10 minutes')`, [nonce]);
  return nonce;
}

/** EIP-4361 sign-in. Returns a session token (shown once) and the user. */
export async function signIn(
  db: Db,
  cfg: Config,
  verify: SignatureVerifier,
  message: string,
  signature: Hex,
): Promise<{ token: string; user: User }> {
  const fields = parseSiweMessage(message);
  if (!fields.address || !fields.nonce) throw new AuthError("malformed message");
  if (fields.chainId !== cfg.CHAIN_ID) throw new AuthError("wrong chain");
  if (!validateSiweMessage({ message: fields, domain: cfg.SIWE_DOMAIN, time: new Date() })) {
    throw new AuthError("message expired or for another domain");
  }
  // single-use nonce
  const used = await db.query(`DELETE FROM nonces WHERE nonce = $1 AND expires_at > now() RETURNING nonce`, [fields.nonce]);
  if (used.rows.length === 0) throw new AuthError("unknown or used nonce");
  if (!(await verify({ address: fields.address, message, signature }))) throw new AuthError("bad signature");

  const user = await ensureUser(db, fields.address);
  await db.query(`DELETE FROM sessions WHERE user_id = $1 AND expires_at < now()`, [user.id]); // expired ones are dead weight
  const token = randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))`,
    [sha256(token), user.id, cfg.SESSION_TTL_SEC],
  );
  return { token, user };
}

export function siweStatement() {
  return brand.siweStatement;
}

export interface Principal {
  user: User;
  apiKeyId: number | null;
  dailyCapMicro: bigint | null;
}

/** Resolve a bearer token: either an API key (prefixed) or a session token. */
export async function authenticate(q: Queryable, bearer: string | undefined): Promise<Principal | null> {
  if (!bearer) return null;
  const h = sha256(bearer);
  if (bearer.startsWith(brand.apiKeyPrefix)) {
    const { rows } = await q.query(
      `SELECT k.id, k.daily_cap_micro, u.id AS uid, u.wallet, u.deposit_tag FROM api_keys k JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
      [h],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      user: { id: Number(r.uid), wallet: String(r.wallet), depositTag: String(r.deposit_tag) },
      apiKeyId: Number(r.id),
      dailyCapMicro: r.daily_cap_micro == null ? null : big(r.daily_cap_micro),
    };
  }
  const { rows } = await q.query(
    `SELECT u.id, u.wallet, u.deposit_tag FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [h],
  );
  const r = rows[0];
  if (!r) return null;
  return { user: { id: Number(r.id), wallet: String(r.wallet), depositTag: String(r.deposit_tag) }, apiKeyId: null, dailyCapMicro: null };
}

export async function createApiKey(q: Queryable, userId: number, label: string, dailyCapMicro: bigint | null) {
  const key = brand.apiKeyPrefix + randomBytes(32).toString("base64url");
  const { rows } = await q.query(
    `INSERT INTO api_keys (user_id, key_hash, prefix, label, daily_cap_micro) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [userId, sha256(key), key.slice(0, brand.apiKeyPrefix.length + 6), label, dailyCapMicro?.toString() ?? null],
  );
  return { id: Number(rows[0]!.id), key };
}

/** Spent today (UTC) through one API key, in micro-USD. */
export async function keySpentToday(q: Queryable, apiKeyId: number): Promise<bigint> {
  const { rows } = await q.query(
    `SELECT COALESCE(SUM(cost_micro),0) AS s FROM jobs
     WHERE api_key_id = $1 AND paid_with = 'credits' AND status <> 'failed' AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [apiKeyId],
  );
  return big(rows[0]?.s);
}
