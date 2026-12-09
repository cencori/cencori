import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { documentJson, listDocuments } from "@/lib/tensor-documents";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** Their documents, newest first, without their text: all, or one conversation's (`?chat=`). */
export async function GET(request: NextRequest) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const asked = request.nextUrl.searchParams.get("chat");
  const chatId = asked && /^[0-9a-f-]{36}$/i.test(asked) ? asked : undefined;
  try {
    const docs = await listDocuments(session.admin, session.user.id, { chatId, limit: 50 });
    return json({ documents: docs.map((doc) => documentJson(doc, false)) });
  } catch (error) {
    console.error("[Tensor Documents] Listing documents failed", error);
    return json({ error: "Tensor could not list your documents." }, 503);
  }
}
