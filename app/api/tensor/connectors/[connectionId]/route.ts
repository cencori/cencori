import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { removeTensorConnection } from "@/lib/tensor-connectors";
import { GITHUB_APP_CONNECTION } from "@/lib/tensor-github-app-connection";

/** DELETE /api/tensor/connectors/:id — disconnect one of the person's apps. */
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ connectionId: string }> }) {
  const session = await authenticateTensorBillingRequest(req);
  if (!session) return NextResponse.json({ error: "Sign in to Tensor to continue.", code: "unauthenticated" }, { status: 401 });
  const { connectionId } = await ctx.params;
  if (connectionId !== GITHUB_APP_CONNECTION && !/^[0-9a-f-]{36}$/i.test(connectionId)) return NextResponse.json({ error: "Not found", code: "not_found" }, { status: 404 });
  const removed = await removeTensorConnection(session.admin, session.user.id, connectionId).catch(() => false);
  return removed
    ? NextResponse.json({ disconnected: true })
    : NextResponse.json({ error: "Not found", code: "not_found" }, { status: 404 });
}
