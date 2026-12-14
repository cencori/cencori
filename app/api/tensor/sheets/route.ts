import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { listSpreadsheets, spreadsheetJson } from "@/lib/tensor-sheets";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** Their spreadsheets, newest first, without their cells: all, or one conversation's (`?chat=`). */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const asked = request.nextUrl.searchParams.get("chat");
  const chatId = asked && /^[0-9a-f-]{36}$/i.test(asked) ? asked : undefined;
  try {
    const sheets = await listSpreadsheets(session.admin, session.user.id, { chatId, limit: 50 });
    return json({ spreadsheets: sheets.map((sheet) => spreadsheetJson(sheet, false)) });
  } catch (error) {
    console.error("[Tensor Sheets] Listing spreadsheets failed", error);
    return json({ error: "Tensor could not list your spreadsheets." }, 503);
  }
}
