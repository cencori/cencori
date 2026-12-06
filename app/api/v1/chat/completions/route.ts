import { NextRequest } from "next/server";
import { handleCorsPreFlight } from "@/lib/gateway-middleware";
import { handleGatewayRequest } from "@/lib/gateway/handler";

/**
 * OpenAI Chat Completions, kept for OpenAI-compatible clients. It runs the same handler and
 * engine as /v1/responses (lib/gateway/handler.ts, lib/gateway/engine.ts) and answers in the
 * Chat Completions shape.
 */

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(req: NextRequest) {
    return handleGatewayRequest(req, "chat");
}
