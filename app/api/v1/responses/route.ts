import { NextRequest } from "next/server";
import { handleCorsPreFlight } from "@/lib/gateway-middleware";
import { handleGatewayRequest } from "@/lib/gateway/handler";

/**
 * The Responses API: Cencori's main API for models and agents. The request handler and engine
 * are shared with /v1/chat/completions (lib/gateway/handler.ts, lib/gateway/engine.ts).
 */

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(req: NextRequest) {
    return handleGatewayRequest(req, "responses");
}
