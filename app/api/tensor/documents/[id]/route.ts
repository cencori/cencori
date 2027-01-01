import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { archiveDocument, documentDocx, DocumentError, documentJson, documentMarkdown, documentPdf, documentPicture, documentView, readDocument, updateDocument } from "@/lib/tensor-documents";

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
    // A picture in the Word file it is, for the page.
    const picture = request.nextUrl.searchParams.get("picture");
    if (picture !== null) {
      const found = await documentPicture(doc, picture);
      if (!found) return json({ error: "There is no such picture." }, 404);
      return new NextResponse(new Uint8Array(found.bytes), { headers: { "cache-control": "private, max-age=3600", "content-security-policy": "default-src 'none'; sandbox", "content-type": found.type, "x-content-type-options": "nosniff" } });
    }
    const format = request.nextUrl.searchParams.get("format");
    if (format === null) {
      // Asked for by the page on the web, which draws it; the phone and others need only the words.
      const view = request.nextUrl.searchParams.get("view") === "page" ? await documentView(doc) : null;
      const document = documentJson(doc);
      return json({ document: view ? { ...document, look: { ...doc.source?.look, view } } : document });
    }
    const send = (body: string | Buffer, name: string, type: string) =>
      new NextResponse(typeof body === "string" ? body : new Uint8Array(body), {
        headers: { ...noStoreHeaders(), "content-disposition": `attachment; filename="${name}"`, "content-type": type },
      });
    if (format === "docx") return send(await documentDocx(doc), fileName(doc.title, "docx"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    if (format === "pdf") return send(await documentPdf(doc), fileName(doc.title, "pdf"), "application/pdf");
    if (format === "md") return send(await documentMarkdown(doc), fileName(doc.title, "md"), "text/markdown; charset=utf-8");
    return json({ error: "There is no such format." }, 404);
  } catch (error) {
    if (error instanceof DocumentError) return json({ error: error.message }, error.status);
    console.error("[Tensor Documents] Reading a document failed", error);
    return json({ error: "Tensor could not open this document." }, 503);
  }
}

/** Keeps a picture for the document: its bytes as the body. Gives `{ name }`, to put in its Markdown (lib/tensor-document-images.ts). */
export async function POST(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { id } = await context.params;
  try {
    if (!(await readDocument(session.admin, session.user.id, id))) return json({ error: "That document does not exist." }, 404);
    const { keepImage, MAX_IMAGE_BYTES } = await import("@/lib/tensor-document-images");
    if (Number(request.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) return json({ error: "That picture is too large: 12 MB at most." }, 413);
    return json({ name: await keepImage(session.user.id, new Uint8Array(await request.arrayBuffer())) }, 201);
  } catch (error) {
    if (error instanceof DocumentError) return json({ error: error.message }, error.status);
    console.error("[Tensor Documents] Keeping a picture failed", error);
    return json({ error: "The picture could not be added. Try again shortly." }, 503);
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
    const was = await readDocument(session.admin, session.user.id, id);
    if (!was) return json({ error: "That document does not exist." }, 404);
    const doc = await updateDocument(session.admin, session.user.id, id, { title: change.title, body: change.body }, Boolean(was.source));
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
