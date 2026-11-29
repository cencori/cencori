#!/usr/bin/env node
/**
 * Moves old log rows out of the production database onto this computer, a month at a time.
 *
 * Each table's rows from months before the kept window are written to
 *   <out>/<table>/<YYYY-MM>.jsonl.gz      (one JSON object per line, gzip)
 * and recorded in <out>/manifest.jsonl (rows, bytes, sha256). With --delete, a month's rows are
 * deleted from the database only after its file has been read back and every row counted. Without
 * it, nothing is written or deleted: it says what it would do.
 *
 *   DATABASE_URL=... node scripts/archive-logs.mjs                 # what it would do
 *   DATABASE_URL=... node scripts/archive-logs.mjs --delete        # archive, check, delete
 *
 * Options:
 *   --keep-months N   Whole months kept in the database besides the current one (default 1)
 *   --tables a,b      Only these tables (default: the list below)
 *   --out DIR         Where the archive goes (default: ~/Cencori log archive)
 *
 * The connection string is read from DATABASE_URL and never printed. Deleted rows leave space
 * Postgres reuses for new ones; the disk figure shrinks only with VACUUM FULL or partitions.
 */

import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip, createGzip } from "node:zlib";
import { once } from "node:events";
import pg from "pg";

/** Log tables and the column that says when each row happened. */
const TABLES = {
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

const BATCH = 5000;
const DELETE_BATCH = 10000;

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const deleting = process.argv.includes("--delete");
const keepMonths = Math.max(0, Number(option("--keep-months", "1")) || 0);
const only = option("--tables", "");
const out = option("--out", join(homedir(), "Cencori log archive"));
const tables = only ? Object.fromEntries(only.split(",").map((name) => [name.trim(), TABLES[name.trim()] ?? "created_at"])) : TABLES;

if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to the production database's connection string (it is not printed).");
  process.exit(1);
}

const ident = (name) => `"${name.replaceAll('"', '""')}"`;
const monthName = (date) => date.toISOString().slice(0, 7);

/** The first moment of the first month kept in the database. */
function cutoff() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - keepMonths, 1));
}

async function hasColumn(client, table, column) {
  const { rows } = await client.query(
    "select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2",
    [table, column],
  );
  return rows.length > 0;
}

/** The months before the cutoff that still have rows, with how many. */
async function months(client, table, column, before) {
  const { rows } = await client.query(
    `select date_trunc('month', ${ident(column)} at time zone 'UTC') as month, count(*)::bigint as rows
       from ${ident(table)} where ${ident(column)} < $1 group by 1 order by 1`,
    [before],
  );
  return rows.map((row) => ({ start: new Date(Date.UTC(row.month.getFullYear(), row.month.getMonth(), 1)), rows: Number(row.rows) }));
}

function nextMonth(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1));
}

/** A file not used yet for this month: a later run that finds more rows adds a second file. */
function freshPath(dir, month) {
  let path = join(dir, `${month}.jsonl.gz`);
  for (let n = 2; existsSync(path); n += 1) path = join(dir, `${month}.${n}.jsonl.gz`);
  return path;
}

/** Writes one month's rows to a gzip file through a cursor; returns how many were written. */
async function writeMonth(client, table, column, from, to, path) {
  const file = createWriteStream(path);
  const gzip = createGzip({ level: 9 });
  gzip.pipe(file);
  let written = 0;
  try {
    await client.query(
      `declare archive_rows no scroll cursor for
         select row_to_json(t)::text as line from ${ident(table)} t
          where ${ident(column)} >= $1 and ${ident(column)} < $2 order by ${ident(column)}`,
      [from, to],
    );
    for (;;) {
      const { rows } = await client.query(`fetch ${BATCH} from archive_rows`);
      if (rows.length === 0) break;
      for (const row of rows) {
        if (!gzip.write(row.line + "\n")) await once(gzip, "drain");
      }
      written += rows.length;
    }
    await client.query("close archive_rows");
  } catch (error) {
    gzip.destroy();
    throw error;
  }
  gzip.end();
  await once(file, "close");
  return written;
}

/** Reads a file back: how many lines it holds, and its sha256. */
async function readBack(path) {
  const hash = createHash("sha256");
  const raw = createReadStream(path);
  raw.on("data", (chunk) => hash.update(chunk));
  const lines = createInterface({ input: raw.pipe(createGunzip()), crlfDelay: Infinity });
  let count = 0;
  for await (const line of lines) {
    if (line) {
      JSON.parse(line);
      count += 1;
    }
  }
  return { count, sha256: hash.digest("hex") };
}

async function deleteMonth(client, table, column, from, to) {
  let removed = 0;
  for (;;) {
    const result = await client.query(
      `delete from ${ident(table)} where ctid in (
         select ctid from ${ident(table)} where ${ident(column)} >= $1 and ${ident(column)} < $2 limit ${DELETE_BATCH})`,
      [from, to],
    );
    removed += result.rowCount ?? 0;
    if ((result.rowCount ?? 0) < DELETE_BATCH) return removed;
  }
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: "cencori-archive-logs" });
await client.connect();
// A delete that waits on a lock gives up, rather than holding up the app behind it.
await client.query("set lock_timeout = '5s'");

const before = cutoff();
console.log(`${deleting ? "Archiving and deleting" : "Would archive (nothing written or deleted; add --delete)"} rows from before ${before.toISOString().slice(0, 10)} into ${out}\n`);

let total = 0;
for (const [table, column] of Object.entries(tables)) {
  if (!(await hasColumn(client, table, column))) {
    console.log(`${table}: skipped (no table, or no ${column} column)`);
    continue;
  }
  const found = await months(client, table, column, before);
  if (found.length === 0) {
    console.log(`${table}: nothing before the cutoff`);
    continue;
  }
  for (const month of found) {
    const from = month.start;
    const to = nextMonth(from) < before ? nextMonth(from) : before;
    const name = monthName(from);
    total += month.rows;
    if (!deleting) {
      console.log(`${table} ${name}: ${month.rows.toLocaleString()} rows`);
      continue;
    }
    const dir = join(out, table);
    mkdirSync(dir, { recursive: true });
    const path = freshPath(dir, name);
    // One snapshot for the month: the delete sees exactly the rows the file holds, and a row that
    // arrives meanwhile is neither written nor deleted (the next run takes it).
    await client.query("begin isolation level repeatable read");
    let written;
    let removed;
    let check;
    try {
      written = await writeMonth(client, table, column, from, to, path);
      check = await readBack(path);
      if (check.count !== written) throw new Error(`wrote ${written} rows but read back ${check.count}`);
      removed = await deleteMonth(client, table, column, from, to);
      if (removed !== written) throw new Error(`would delete ${removed} rows but archived ${written}`);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      rmSync(path, { force: true });
      console.error(`${table} ${name}: stopped, nothing deleted (${error instanceof Error ? error.message : error}).`);
      process.exit(1);
    }
    const bytes = statSync(path).size;
    appendFileSync(
      join(out, "manifest.jsonl"),
      JSON.stringify({ table, month: name, file: path, rows: written, deleted: removed, bytes, sha256: check.sha256, archivedAt: new Date().toISOString() }) + "\n",
    );
    console.log(`${table} ${name}: ${written.toLocaleString()} rows archived (${(bytes / 1048576).toFixed(1)} MB) and deleted`);
  }
}

await client.end();
console.log(`\n${total.toLocaleString()} rows ${deleting ? "archived" : "would be archived"}.`);
