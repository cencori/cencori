import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { isUuid } from "@/lib/tensor-chats";
import {
  readResearchRun,
  requestResearchStop,
  researchQuestion,
  saveEditedReport,
  RESEARCH_FILES,
  researchRunJson,
  type ResearchFile,
} from "@/lib/tensor-research";
import { bibtexToRis } from "@/lib/tensor-research-bibtex";
import { reportDocx, reportPdf } from "@/lib/tensor-research-export";

type Context = { params: Promise<{ chatId: string; runId: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/**
 * A research run in a plain chat (lib/tensor-research.ts): how it is going, for the card the page
 * polls while it runs. With `?file=report|sources|bibliography`, one of the files it made, to
 * download; `&format=docx|pdf` for the report, `&format=ris` for the references.
 */
export async function GET(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { chatId, runId } = await context.params;
  if (!isUuid(runId)) return json({ error: "That research does not exist." }, 404);
  try {
    const run = await readResearchRun(session.admin, session.user.id, runId);
    if (!run || run.chat_id !== chatId) return json({ error: "That research does not exist." }, 404);
    const file = request.nextUrl.searchParams.get("file");
    if (file === null) {
      // The academic version of earlier research says what it is written from, on its card.
      return json({ run: researchRunJson(run, await researchQuestion(session.admin, session.user.id, run.rewrites_run_id)) });
    }
    if (!(file in RESEARCH_FILES)) return json({ error: "There is no such file." }, 404);
    const text = run[file as ResearchFile];
    if (!text) return json({ error: "This research did not make that file." }, 404);
    const format = request.nextUrl.searchParams.get("format");
    const send = (body: string | Buffer, name: string, type: string) =>
      new NextResponse(typeof body === "string" ? body : new Uint8Array(body), {
        headers: { ...noStoreHeaders(), "content-disposition": `attachment; filename="${name}"`, "content-type": type },
      });
    // The report in the formats people write and submit in; the references for a reference manager.
    if (file === "report" && format === "docx") {
      return send(await reportDocx(text, run.question), "report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    }
    if (file === "report" && format === "pdf") return send(await reportPdf(text, run.question), "report.pdf", "application/pdf");
    if (file === "bibliography" && format === "ris") return send(bibtexToRis(text), "references.ris", "application/x-research-info-systems; charset=utf-8");
    if (format !== null) return json({ error: "There is no such format." }, 404);
    const { name, type } = RESEARCH_FILES[file as ResearchFile];
    return send(text, name, type);
  } catch (error) {
    console.error("[Tensor Research] Reading a run failed", error);
    return json({ error: "Tensor could not load this research." }, 503);
  }
}

/** Stops a run: its turn is interrupted, and whatever report it has written so far is kept. */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { chatId, runId } = await context.params;
  if (!isUuid(runId)) return json({ error: "That research does not exist." }, 404);
  try {
    const run = await readResearchRun(session.admin, session.user.id, runId);
    if (!run || run.chat_id !== chatId) return json({ error: "That research does not exist." }, 404);
    const stopping = await requestResearchStop(session.admin, session.user.id, runId);
    const stopped = stopping ?? run;
    return json({ run: researchRunJson(stopped, await researchQuestion(session.admin, session.user.id, stopped.rewrites_run_id)) });
  } catch (error) {
    console.error("[Tensor Research] Stopping a run failed", error);
    return json({ error: "Tensor could not stop this research." }, 503);
  }
}

/** Keeps the person's edit to the run's report (`{ report }`, Markdown), from the report panel. */
export async function PUT(request: NextRequest, context: Context) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { chatId, runId } = await context.params;
  if (!isUuid(runId)) return json({ error: "That research does not exist." }, 404);
  let report: unknown;
  try {
    ({ report } = (await request.json()) as { report?: unknown });
  } catch {
    return json({ error: "Send the report as JSON." }, 400);
  }
  if (typeof report !== "string") return json({ error: "Send the report as text." }, 400);
  try {
    const run = await readResearchRun(session.admin, session.user.id, runId);
    if (!run || run.chat_id !== chatId) return json({ error: "That research does not exist." }, 404);
    const saved = await saveEditedReport(session.admin, run, report);
    return saved.ok ? json({ saved: true }) : json({ error: saved.error }, saved.status);
  } catch (error) {
    console.error("[Tensor Research] Saving an edited report failed", error);
    return json({ error: "The report could not be saved. Try again shortly." }, 503);
  }
}
