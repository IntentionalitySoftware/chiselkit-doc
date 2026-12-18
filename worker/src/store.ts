// SQLite layout of a DocumentObject (docs/contracts/p3.md §6.1): kv rows and values split into parts.
import { LIMITS } from "./contract.ts";

export type Sql = { exec(query: string, ...bindings: unknown[]): { toArray(): any[]; one(): any } };
const enc = new TextEncoder();
const dec = new TextDecoder();

export const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS parts(kind TEXT NOT NULL, key INTEGER NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (kind, key, part))",
  "CREATE TABLE IF NOT EXISTS snapshots(tx INTEGER PRIMARY KEY, release TEXT NOT NULL, digest TEXT NOT NULL, bytes INTEGER NOT NULL)",
  "CREATE TABLE IF NOT EXISTS migrations(tx INTEGER PRIMARY KEY, release TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL)",
];

export const hasTables = (sql: Sql) => sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'").toArray().length > 0;
export function createTables(sql: Sql) { for (const q of SCHEMA) sql.exec(q); }

export function kvGet(sql: Sql, key: string): any {
  if (!hasTables(sql)) return undefined;
  const rows = sql.exec("SELECT value FROM kv WHERE key = ?", key).toArray();
  return rows.length ? JSON.parse(rows[0].value) : undefined;
}
export function kvPut(sql: Sql, key: string, value: unknown) { sql.exec("INSERT OR REPLACE INTO kv(key, value) VALUES (?, ?)", key, JSON.stringify(value)); }

export function putBytes(sql: Sql, kind: string, key: number, bytes: Uint8Array) {
  sql.exec("DELETE FROM parts WHERE kind = ? AND key = ?", kind, key);
  const n = Math.max(1, Math.ceil(bytes.length / LIMITS.partBytes));
  for (let i = 0; i < n; i++) sql.exec("INSERT INTO parts(kind, key, part, data) VALUES (?, ?, ?, ?)", kind, key, i, bytes.subarray(i * LIMITS.partBytes, (i + 1) * LIMITS.partBytes));
}
export const putJson = (sql: Sql, kind: string, key: number, value: unknown) => putBytes(sql, kind, key, enc.encode(typeof value === "string" ? value : JSON.stringify(value)));

const join = (chunks: ArrayBuffer[]) => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let o = 0;
  for (const c of chunks) { out.set(new Uint8Array(c), o); o += c.byteLength; }
  return out;
};
export function getBytes(sql: Sql, kind: string, key: number): Uint8Array | null {
  const rows = sql.exec("SELECT data FROM parts WHERE kind = ? AND key = ? ORDER BY part", kind, key).toArray();
  return rows.length ? join(rows.map((r) => r.data)) : null;
}
export function getJson(sql: Sql, kind: string, key: number): any {
  const b = getBytes(sql, kind, key);
  return b === null ? undefined : JSON.parse(dec.decode(b));
}
/** Values of `kind` for keys from..to (inclusive), in key order. */
export function getRange(sql: Sql, kind: string, from: number, to: number): { key: number; text: string }[] {
  const out: { key: number; text: string }[] = [];
  let key = -1, chunks: ArrayBuffer[] = [];
  const flush = () => { if (chunks.length) out.push({ key, text: dec.decode(join(chunks)) }); chunks = []; };
  for (const r of sql.exec("SELECT key, data FROM parts WHERE kind = ? AND key >= ? AND key <= ? ORDER BY key, part", kind, from, to).toArray()) {
    if (r.key !== key) { flush(); key = r.key; }
    chunks.push(r.data);
  }
  flush();
  return out;
}
export function bytesOf(sql: Sql, kind: string, after: number): number {
  return Number(sql.exec("SELECT COALESCE(SUM(length(data)), 0) AS n FROM parts WHERE kind = ? AND key > ?", kind, after).one().n);
}
export function hasData(sql: Sql): boolean {
  if (!hasTables(sql)) return false;
  return sql.exec("SELECT 1 FROM parts LIMIT 1").toArray().length > 0 || sql.exec("SELECT 1 FROM kv WHERE key <> 'tombstone' LIMIT 1").toArray().length > 0;
}
