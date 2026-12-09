import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const schemaSql = readFileSync(fileURLToPath(new URL("./schema.sql", import.meta.url)), "utf8");

export async function openDb(url: string): Promise<Db> {
  const db = url.startsWith("postgres://") || url.startsWith("postgresql://") ? pgDb(url) : await pgliteDb(url);
  await db.query(schemaSql);
  return db;
}

async function pgliteDb(url: string): Promise<Db> {
  const lite = url === "memory://" ? new PGlite() : new PGlite(url);
  await lite.waitReady;
  return {
    async query(sql, params) {
      if (!params || params.length === 0) {
        const res = await lite.exec(sql);
        return { rows: (res.at(-1)?.rows ?? []) as never[] };
      }
      return (await lite.query(sql, params)) as { rows: never[] };
    },
    tx: (fn) => lite.transaction((t) => fn({ query: (s, p) => t.query(s, p ?? []) as never })),
    close: () => lite.close(),
  };
}

function pgDb(url: string): Db {
  // A stuck query must not hold row locks (and a pool slot) forever: the server cancels any
  // statement after 30 s, and ends a session idle inside an open transaction after 60 s.
  const pool = new pg.Pool({ connectionString: url, statement_timeout: 30_000, idle_in_transaction_session_timeout: 60_000 });
  // An idle client that loses its connection (database restart, network blip) emits 'error' on the
  // pool; without a listener Node treats it as uncaught and the whole gateway exits.
  pool.on("error", (e) => console.error("[db] idle client error:", e.message));
  return {
    async query(sql, params) {
      return (await pool.query(sql, params)) as never;
    },
    async tx(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const out = await fn({ query: (s, p) => client.query(s, p) as never });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        // A failed ROLLBACK means the connection is gone: keep the original error, and drop the
        // client instead of handing a broken one back to the pool.
        await client.query("ROLLBACK").catch((r: Error) => (broken = r));
        throw e;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}

/** Postgres BIGINT / NUMERIC come back as string or number depending on driver. */
export const big = (v: unknown): bigint => BigInt(String(v ?? 0));
