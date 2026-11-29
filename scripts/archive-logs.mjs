#!/usr/bin/env node
/**
 * Moves old log rows from the production database onto this computer, a month at a time, through
 * Cencori (the database is reachable only inside Brimble's network): lib/log-archive.ts and
 * app/api/internal/log-archive.
 *
 * Each table's months older than the kept window are saved to
 *   <out>/<table>/<YYYY-MM>.jsonl.gz      (one JSON object per line, gzip)
 * a day at a time, read back and counted, and recorded in <out>/manifest.jsonl. With --delete, a
 * month is then deleted from the database, and only if the database counts the same rows for it
 * (Cencori checks, in the same transaction as the delete). Without it, nothing is saved or deleted.
 *
 *   CENCORI_ARCHIVE_TOKEN=... node scripts/archive-logs.mjs            # what it would do
 *   CENCORI_ARCHIVE_TOKEN=... node scripts/archive-logs.mjs --delete   # save, check, delete
 *
 * Options:
 *   --keep-months N   Whole months kept in the database besides the current one (default 1, the least)
 *   --out DIR         Where the archive goes (default: ~/Cencori log archive)
 *   --origin URL      Cencori (default https://cencori.com)
 *
 * The token is read from CENCORI_ARCHIVE_TOKEN and never printed.
 */

import { createHash } from "node:crypto";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at > 0 && process.argv[at + 1] ? process.argv[at + 1] : fallback;
}

const deleting = process.argv.includes("--delete");
const keepMonths = Math.max(1, Number(option("--keep-months", "1")) || 1);
const out = option("--out", join(homedir(), "Cencori log archive"));
const origin = option("--origin", "https://cencori.com").replace(/\/+$/, "");
const token = process.env.CENCORI_ARCHIVE_TOKEN;

if (!token) {
  console.error("Set CENCORI_ARCHIVE_TOKEN (it is not printed).");
  process.exit(1);
}

const endpoint = `${origin}/api/internal/log-archive`;
const headers = { authorization: `Bearer ${token}` };

async function answer(response) {
  const said = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(said.error || `Cencori answered ${response.status}`);
  return said;
}

/** Every day of a month, as YYYY-MM-DD. */
function daysOf(month) {
  const [year, number] = month.split("-").map(Number);
  const count = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, "0")}`);
}

/** A file not used yet for this month. */
function freshPath(dir, month) {
  let path = join(dir, `${month}.jsonl.gz`);
  for (let n = 2; existsSync(path); n += 1) path = join(dir, `${month}.${n}.jsonl.gz`);
  return path;
}

/** Saves a month a day at a time into one file (gzip members one after another, read as one). */
async function saveMonth(table, month, path) {
  for (const day of daysOf(month)) {
    const url = `${endpoint}?action=export&table=${encodeURIComponent(table)}&day=${day}&keepMonths=${keepMonths}`;
    let tries = 0;
    for (;;) {
      try {
        const response = await fetch(url, { headers, signal: AbortSignal.timeout(280_000) });
        if (!response.ok) await answer(response);
        await pipeline(Readable.fromWeb(response.body), createWriteStream(path, { flags: "a" }));
        break;
      } catch (error) {
        tries += 1;
        if (tries >= 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, 5000 * tries));
      }
    }
  }
}

/** Reads a file back: how many lines it holds (each one JSON), and its sha256. */
async function readBack(path) {
  const hash = createHash("sha256");
  const raw = createReadStream(path);
  raw.on("data", (chunk) => hash.update(chunk));
  let count = 0;
  for await (const line of createInterface({ input: raw.pipe(createGunzip()), crlfDelay: Infinity })) {
    if (!line) continue;
    JSON.parse(line);
    count += 1;
  }
  return { count, sha256: hash.digest("hex") };
}

const { months } = await answer(await fetch(`${endpoint}?action=plan&keepMonths=${keepMonths}`, { headers }));
console.log(`${deleting ? "Archiving and deleting" : "Would archive (nothing saved or deleted; add --delete)"}: ${months.length} table-month(s) into ${out}\n`);

let total = 0;
for (const { table, month, rows } of months) {
  total += rows;
  if (!deleting) {
    console.log(`${table} ${month}: ${rows.toLocaleString()} rows`);
    continue;
  }
  const dir = join(out, table);
  mkdirSync(dir, { recursive: true });
  const path = freshPath(dir, month);
  try {
    await saveMonth(table, month, path);
    const check = await readBack(path);
    if (check.count !== rows) throw new Error(`saved ${check.count} rows but the plan said ${rows}`);
    const { deleted } = await answer(
      await fetch(`${endpoint}?action=delete`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ table, month, rows: check.count, keepMonths }),
      }),
    );
    const bytes = statSync(path).size;
    appendFileSync(
      join(out, "manifest.jsonl"),
      JSON.stringify({ table, month, file: path, rows: check.count, deleted, bytes, sha256: check.sha256, archivedAt: new Date().toISOString() }) + "\n",
    );
    console.log(`${table} ${month}: ${check.count.toLocaleString()} rows saved (${(bytes / 1048576).toFixed(1)} MB) and deleted`);
  } catch (error) {
    rmSync(path, { force: true });
    console.error(`${table} ${month}: stopped, nothing deleted (${error instanceof Error ? error.message : error}). Run again later.`);
    process.exitCode = 1;
  }
}

console.log(`\n${total.toLocaleString()} rows ${deleting ? "handled" : "would be archived"}.`);
