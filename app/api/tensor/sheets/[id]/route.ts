import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import {
  archiveSpreadsheet,
  readSpreadsheet,
  SheetError,
  sheetCsv,
  sheetFileName,
  spreadsheetJson,
  updateSpreadsheet,
} from "@/lib/tensor-sheets";
import { keepSpreadsheetFile, MAX_FILE_BYTES, openSpreadsheetFile } from "@/lib/tensor-sheet-file";

export const runtime = "nodejs";
export const maxDuration = 60;

type Context = { params: Promise<{ id: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * One of their spreadsheets, for its panel or page: `{ spreadsheet }`, its cells as typed and as
 * shown. With `?format=xlsx`, the whole of it to download as an Excel file; with `?format=csv`, one
 * sheet (`&sheet=`, counted from 0) as CSV. The Excel file says which it is in x-sheet-revision,
 * which the editor on the page gives back with its changes.
 */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  try {
    const sheet = await readSpreadsheet(session.admin, session.user.id, id);
    if (!sheet) return json({ error: "That spreadsheet does not exist." }, 404);
    const format = request.nextUrl.searchParams.get("format");
    if (format === null) return json({ spreadsheet: spreadsheetJson(sheet) });
    const send = (body: string | Buffer, name: string, type: string) =>
      new NextResponse(typeof body === "string" ? body : new Uint8Array(body), {
        headers: { ...noStoreHeaders(), "x-sheet-revision": sheet.updated_at, "content-disposition": `attachment; filename="${name}"`, "content-type": type },
      });
    if (format === "xlsx") {
      const { bytes, extension } = await openSpreadsheetFile(session.admin, sheet);
      return send(bytes, sheetFileName(sheet.title, extension), extension === "xlsm" ? "application/vnd.ms-excel.sheet.macroEnabled.12" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    }
    if (format === "csv") {
      const index = Number(request.nextUrl.searchParams.get("sheet") ?? "0");
      if (!Number.isInteger(index) || index < 0 || index >= sheet.sheets.length) return json({ error: "That spreadsheet has no such sheet." }, 404);
      const name = sheet.sheets.length > 1 ? `${sheet.title} ${sheet.sheets[index]!.name}` : sheet.title;
      return send(sheetCsv(sheet, index), sheetFileName(name, "csv"), "text/csv; charset=utf-8");
    }
    return json({ error: "There is no such format." }, 404);
  } catch (error) {
    if (error instanceof SheetError) return json({ error: error.message }, error.status);
    console.error("[Tensor Sheets] Reading a spreadsheet failed", error);
    return json({ error: "Tensor could not open this spreadsheet." }, 503);
  }
}

/** Keeps their edit: `{ title?, sheets? }`, the sheets whole. Answers with the spreadsheet as kept. */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  let change: { title?: unknown; sheets?: unknown };
  try {
    change = (await request.json()) as { title?: unknown; sheets?: unknown };
  } catch {
    return json({ error: "Send the change as JSON." }, 400);
  }
  try {
    if (!(await readSpreadsheet(session.admin, session.user.id, id))) return json({ error: "That spreadsheet does not exist." }, 404);
    const sheet = await updateSpreadsheet(session.admin, session.user.id, id, { title: change.title, sheets: change.sheets });
    return json({ spreadsheet: spreadsheetJson(sheet) });
  } catch (error) {
    if (error instanceof SheetError) return json({ error: error.message }, error.status);
    console.error("[Tensor Sheets] Saving a spreadsheet failed", error);
    return json({ error: "The spreadsheet could not be saved. Try again shortly." }, 503);
  }
}

/**
 * Keeps the whole Excel file as the editor on the page has it, if nobody has changed the
 * spreadsheet since the x-sheet-revision it names. Answers with the new one, or 409.
 */
export async function PUT(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  const was = request.headers.get("x-sheet-revision");
  if (!was) return json({ error: "Say which revision was changed, in x-sheet-revision." }, 400);
  if (Number(request.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) return json({ error: "That spreadsheet is too large to keep here." }, 413);
  try {
    const sheet = await readSpreadsheet(session.admin, session.user.id, id);
    if (!sheet) return json({ error: "That spreadsheet does not exist." }, 404);
    const kept = await keepSpreadsheetFile(session.admin, session.user.id, sheet, new Uint8Array(await request.arrayBuffer()), was);
    return json({ revision: kept.updated_at });
  } catch (error) {
    if (error instanceof SheetError) return json({ error: error.message }, error.status);
    console.error("[Tensor Sheets] Saving a spreadsheet's file failed", error);
    return json({ error: "The spreadsheet could not be saved. Try again shortly." }, 503);
  }
}

/** Puts a spreadsheet away. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  try {
    return (await archiveSpreadsheet(session.admin, session.user.id, id)) ? json({ deleted: true }) : json({ error: "That spreadsheet does not exist." }, 404);
  } catch (error) {
    console.error("[Tensor Sheets] Deleting a spreadsheet failed", error);
    return json({ error: "Tensor could not delete this spreadsheet." }, 503);
  }
}
