import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { archiveDocument, DocumentError, documentJson, readDocument, updateDocument } from "@/lib/tensor-documents";

export const runtime = "nodejs";
export const maxDuration = 60;

type Context = { params: Promise<{ id: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** A file name from a document's title: letters, digits and dashes. */
function fileName(title: string, extension: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "document";
  return `${base}.${extension}`;
}

/**
 * One of their documents, for its panel: `{ document }`. With `?format=docx|pdf|md`, the document
 * to download in that format (lib/tensor-research-export.ts, as a research report is).
 */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  try {
    const doc = await readDocument(session.admin, session.user.id, id);
    if (!doc) return json({ error: "That document does not exist." }, 404);
    const format = request.nextUrl.searchParams.get("format");
    if (format === null) return json({ document: documentJson(doc) });
    const send = (body: string | Buffer, name: string, type: string) =>
      new NextResponse(typeof body === "string" ? body : new Uint8Array(body), {
        headers: { ...noStoreHeaders(), "content-disposition": `attachment; filename="${name}"`, "content-type": type },
      });
    const { reportDocx, reportPdf } = await import("@/lib/tensor-research-export");
    if (format === "docx") return send(await reportDocx(doc.body, doc.title), fileName(doc.title, "docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    if (format === "pdf") return send(await reportPdf(doc.body, doc.title), fileName(doc.title, "pdf"), "application/pdf");
    if (format === "md") return send(doc.body, fileName(doc.title, "md"), "text/markdown; charset=utf-8");
    return json({ error: "There is no such format." }, 404);
  } catch (error) {
    console.error("[Tensor Documents] Reading a document failed", error);
    return json({ error: "Tensor could not open this document." }, 503);
  }
}

/** Keeps their edit: `{ title?, body? }` (Markdown). */
export async function PATCH(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  let change: { title?: unknown; body?: unknown };
  try {
    change = (await request.json()) as { title?: unknown; body?: unknown };
  } catch {
    return json({ error: "Send the change as JSON." }, 400);
  }
  try {
    if (!(await readDocument(session.admin, session.user.id, id))) return json({ error: "That document does not exist." }, 404);
    const doc = await updateDocument(session.admin, session.user.id, id, { title: change.title, body: change.body });
    return json({ document: documentJson(doc, false) });
  } catch (error) {
    if (error instanceof DocumentError) return json({ error: error.message }, error.status);
    console.error("[Tensor Documents] Saving a document failed", error);
    return json({ error: "The document could not be saved. Try again shortly." }, 503);
  }
}

/** Puts a document away. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  try {
    return (await archiveDocument(session.admin, session.user.id, id)) ? json({ deleted: true }) : json({ error: "That document does not exist." }, 404);
  } catch (error) {
    console.error("[Tensor Documents] Deleting a document failed", error);
    return json({ error: "Tensor could not delete this document." }, 503);
  }
}
