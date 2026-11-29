import { NextRequest, NextResponse } from "next/server";

import { ArchiveError, authorized, dayStart, deleteMonth, exportDay, monthStart, plan, sizes } from "@/lib/log-archive";

// Moving old log rows to Bola's laptop (lib/log-archive.ts, scripts/archive-logs.mjs).
//   GET  ?action=sizes                             where the database's space goes (read only)
//   GET  ?action=plan&keepMonths=1                 which months can go, with row counts
//   GET  ?action=export&table=T&day=YYYY-MM-DD     one day of a table, as gzip JSON lines
//   POST ?action=delete  { table, month, rows, keepMonths }   delete a month, if its count matches
// Behind LOG_ARCHIVE_TOKEN; without it, or without the token, there is nothing here.

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

function failed(error: unknown) {
  if (error instanceof ArchiveError) return NextResponse.json({ error: error.message }, { status: error.status });
  console.error("[Log archive] Failed", error);
  return NextResponse.json({ error: "The archive could not do that." }, { status: 503 });
}

export async function GET(request: NextRequest) {
  if (!authorized(request.headers.get("authorization"))) return notFound();
  const params = request.nextUrl.searchParams;
  const keepMonths = Number(params.get("keepMonths") ?? "1");
  try {
    if (params.get("action") === "sizes") return NextResponse.json(await sizes(Number(params.get("limit") ?? "20")));
    if (params.get("action") === "plan") return NextResponse.json({ months: await plan(keepMonths) });
    if (params.get("action") === "export") {
      const table = params.get("table") ?? "";
      const day = dayStart(params.get("day") ?? "", keepMonths);
      const body = await exportDay(table, day);
      return new Response(body, { headers: { "Cache-Control": "no-store", "Content-Type": "application/gzip" } });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return failed(error);
  }
}

export async function POST(request: NextRequest) {
  if (!authorized(request.headers.get("authorization"))) return notFound();
  if (request.nextUrl.searchParams.get("action") !== "delete") return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  try {
    const body = (await request.json()) as { table?: unknown; month?: unknown; rows?: unknown; keepMonths?: unknown };
    const rows = Number(body.rows);
    if (!Number.isInteger(rows) || rows < 0) throw new ArchiveError(400, "rows must be a whole number");
    const month = monthStart(String(body.month ?? ""), Number(body.keepMonths ?? 1));
    const deleted = await deleteMonth(String(body.table ?? ""), month, rows);
    return NextResponse.json({ deleted });
  } catch (error) {
    return failed(error);
  }
}
