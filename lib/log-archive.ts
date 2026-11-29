import "server-only";

import { timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { createGzip } from "node:zlib";

import pg from "pg";

/**
 * Old log rows, moved off the production database onto Bola's laptop (scripts/archive-logs.mjs),
 * through Cencori because the database is reachable only inside Brimble's network.
 *
 * The laptop asks for a plan (which log tables have whole months older than the kept window),
 * downloads each month a day at a time, counts what it saved, then asks for that month to be
 * deleted with the count. The delete happens only if the database counts the same rows for that
 * month, in the same transaction as the delete; otherwise nothing is deleted.
 *
 * Only the tables below, and never the current month or the one before it. Behind a token of its
 * own (LOG_ARCHIVE_TOKEN); without it set, the route says nothing exists.
 */

/** The log tables that can be archived, and when each row happened. */
export const ARCHIVE_TABLES: Record<string, string> = {
  api_gateway_request_logs: "created_at",
  web_request_logs: "created_at",
  ai_requests: "created_at",
  basecode_usage_events: "created_at",
  studio_events: "created_at",
  tensor_chat_traces: "created_at",
  platform_events: "created_at",
  session_events: "created_at",
  webhook_deliveries: "created_at",
  email_sends: "created_at",
};

/** Whole months kept besides the current one; never fewer than this. */
export const MIN_KEEP_MONTHS = 1;

const FETCH_ROWS = 2000;
const DELETE_ROWS = 10000;

export class ArchiveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Whether the request carries the archive's token. */
export function authorized(header: string | null, token = process.env.LOG_ARCHIVE_TOKEN): boolean {
  if (!token || token.length < 32 || !header?.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice(7));
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/** The first moment of the first month kept in the database. */
export function cutoff(keepMonths: number, now = new Date()): Date {
  const keep = Math.max(MIN_KEEP_MONTHS, Math.floor(keepMonths) || MIN_KEEP_MONTHS);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - keep, 1));
}

/** A month ("2026-08") as its first moment, or an error if it is not one or is too recent. */
export function monthStart(month: string, keepMonths: number, now = new Date()): Date {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) throw new ArchiveError(400, "month must be YYYY-MM");
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  if (nextMonth(start) > cutoff(keepMonths, now)) throw new ArchiveError(400, "that month is still kept in the database");
  return start;
}

/** A day ("2026-08-14") as its first moment, inside an archivable month. */
export function dayStart(day: string, keepMonths: number, now = new Date()): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) throw new ArchiveError(400, "day must be YYYY-MM-DD");
  monthStart(`${match[1]}-${match[2]}`, keepMonths, now);
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (start.getUTCMonth() !== Number(match[2]) - 1) throw new ArchiveError(400, "no such day");
  return start;
}

export function nextMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

export function column(table: string): string {
  const found = ARCHIVE_TABLES[table];
  if (!found) throw new ArchiveError(400, "not a table that can be archived");
  return found;
}

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

let pool: pg.Pool | null = null;
function database(): pg.Pool {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new ArchiveError(503, "the database is not configured here");
  pool ??= new pg.Pool({ connectionString, max: 2, application_name: "cencori-log-archive", idleTimeoutMillis: 30_000 });
  return pool;
}

/** Each archivable table's months before the cutoff, with how many rows each holds. */
export async function plan(keepMonths: number): Promise<Array<{ table: string; month: string; rows: number }>> {
  const before = cutoff(keepMonths);
  const db = database();
  const found: Array<{ table: string; month: string; rows: number }> = [];
  for (const [table, at] of Object.entries(ARCHIVE_TABLES)) {
    const exists = await db.query(
      "select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2",
      [table, at],
    );
    if (!exists.rowCount) continue;
    const { rows } = await db.query<{ month: string; rows: string }>(
      `select to_char(date_trunc('month', ${ident(at)} at time zone 'UTC'), 'YYYY-MM') as month, count(*)::bigint as rows
         from ${ident(table)} where ${ident(at)} < $1 group by 1 order by 1`,
      [before],
    );
    for (const row of rows) found.push({ table, month: row.month, rows: Number(row.rows) });
  }
  return found;
}

/** One day of one table, as gzip-compressed JSON lines, read through a cursor. */
export async function exportDay(table: string, day: Date): Promise<ReadableStream<Uint8Array>> {
  const at = column(table);
  const to = new Date(day.getTime() + 86_400_000);
  const client = await database().connect();
  let open = true;
  const release = async () => {
    if (!open) return;
    open = false;
    await client.query("rollback").catch(() => {});
    client.release();
  };
  await client.query("begin read only");
  // Times in the archive are UTC, whatever the server's own setting.
  await client.query("set local timezone = 'UTC'");
  await client.query(
    `declare archive_day no scroll cursor for
       select row_to_json(t)::text as line from ${ident(table)} t
        where ${ident(at)} >= $1 and ${ident(at)} < $2 order by ${ident(at)}`,
    [day, to],
  );
  const lines = new Readable({
    async read() {
      try {
        const { rows } = await client.query<{ line: string }>(`fetch ${FETCH_ROWS} from archive_day`);
        if (rows.length === 0) {
          await release();
          this.push(null);
          return;
        }
        this.push(rows.map((row) => row.line).join("\n") + "\n");
      } catch (error) {
        await release();
        this.destroy(error as Error);
      }
    },
    async destroy(error, done) {
      await release();
      done(error);
    },
  });
  return Readable.toWeb(lines.pipe(createGzip({ level: 6 }))) as ReadableStream<Uint8Array>;
}

/**
 * Deletes a month of one table, only if it holds exactly the rows the laptop saved: counted and
 * deleted in one snapshot, so what is deleted is what was counted.
 */
export async function deleteMonth(table: string, month: Date, expected: number): Promise<number> {
  const at = column(table);
  const to = nextMonth(month);
  const client = await database().connect();
  try {
    await client.query("begin isolation level repeatable read");
    await client.query("set local lock_timeout = '5s'");
    const counted = await client.query<{ rows: string }>(
      `select count(*)::bigint as rows from ${ident(table)} where ${ident(at)} >= $1 and ${ident(at)} < $2`,
      [month, to],
    );
    const there = Number(counted.rows[0]?.rows ?? 0);
    if (there !== expected) {
      await client.query("rollback");
      throw new ArchiveError(409, `the database holds ${there} rows for that month, not ${expected}; nothing deleted`);
    }
    let removed = 0;
    for (;;) {
      const result = await client.query(
        `delete from ${ident(table)} where ctid in (
           select ctid from ${ident(table)} where ${ident(at)} >= $1 and ${ident(at)} < $2 limit ${DELETE_ROWS})`,
        [month, to],
      );
      removed += result.rowCount ?? 0;
      if ((result.rowCount ?? 0) < DELETE_ROWS) break;
    }
    if (removed !== expected) {
      await client.query("rollback");
      throw new ArchiveError(409, `would delete ${removed} rows, not ${expected}; nothing deleted`);
    }
    await client.query("commit");
    return removed;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Where the database's space goes (read only): its total size, and its biggest tables with their
 * data, index and TOAST (large values) sizes, live and dead rows, and when they were last vacuumed.
 */
export async function sizes(limit = 20): Promise<{
  database: string;
  databaseBytes: number;
  tables: Array<Record<string, string | number | null>>;
  wal: string | null;
}> {
  const db = database();
  const total = await db.query<{ pretty: string; bytes: string }>(
    "select pg_size_pretty(pg_database_size(current_database())) as pretty, pg_database_size(current_database())::bigint as bytes",
  );
  const { rows } = await db.query<Record<string, string | number | null>>(
    `select c.relname as table,
            pg_size_pretty(pg_total_relation_size(c.oid)) as total,
            pg_total_relation_size(c.oid)::bigint as total_bytes,
            pg_size_pretty(pg_relation_size(c.oid)) as data,
            pg_size_pretty(pg_indexes_size(c.oid)) as indexes,
            pg_size_pretty(coalesce(pg_total_relation_size(c.reltoastrelid), 0)) as toast,
            s.n_live_tup::bigint as live_rows,
            s.n_dead_tup::bigint as dead_rows,
            greatest(s.last_vacuum, s.last_autovacuum)::text as last_vacuum
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       left join pg_stat_user_tables s on s.relid = c.oid
      where c.relkind in ('r', 'm', 'p') and n.nspname not in ('pg_catalog', 'information_schema')
      order by pg_total_relation_size(c.oid) desc
      limit $1`,
    [Math.min(Math.max(limit, 1), 100)],
  );
  // The write-ahead log, when the role may see it.
  const wal = await db
    .query<{ pretty: string }>("select pg_size_pretty(sum(size)) as pretty from pg_ls_waldir()")
    .then((result) => result.rows[0]?.pretty ?? null)
    .catch(() => null);
  return { database: total.rows[0].pretty, databaseBytes: Number(total.rows[0].bytes), tables: rows, wal };
}
