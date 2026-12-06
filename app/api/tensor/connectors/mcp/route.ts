import { NextRequest, NextResponse } from "next/server";
import { authenticateTensorInferenceRequest } from "@/lib/tensor-cloud-tasks";
import { handleMcpMessage, type JsonRpcMessage, type ServedConnection, type ServedTool } from "@/lib/connectors/mcp-endpoint";
import { runTensorTool, servedTensorConnections } from "@/lib/tensor-connectors";

export const maxDuration = 60;

/**
 * POST /api/tensor/connectors/mcp — the person's connected apps as an MCP server, for their agent:
 * the desktop app (the person's own sign-in, through its local bridge) or a cloud task (its task
 * token, for the task's owner). Each call is charged to the person's turn.
 */
export async function POST(req: NextRequest) {
  const session = await authenticateTensorInferenceRequest(req.headers.get("authorization"));
  if (!session) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Sign in to Tensor to continue." } }, { status: 401 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const userId = session.user.id;
  let loaded: Promise<ServedConnection[]> | null = null;
  const ctx = {
    connections: () => (loaded ??= servedTensorConnections(session.admin, userId)),
    all: req.nextUrl.searchParams.get("tools") === "all",
    run: (tool: ServedTool, args: Record<string, unknown>) => runTensorTool(session.admin, userId, tool, args),
  };
  const messages = Array.isArray(body) ? body : [body];
  const answers = (await Promise.all(messages.map((message) => handleMcpMessage(message as JsonRpcMessage, ctx)))).filter((answer) => answer !== null);
  if (answers.length === 0) return new NextResponse(null, { status: 202 });
  return NextResponse.json(Array.isArray(body) ? answers : answers[0], { headers: { "Cache-Control": "no-store" } });
}
