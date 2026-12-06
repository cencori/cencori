/**
 * /api/ai/chat — the legacy Cencori door onto the shared gateway handler.
 *
 * Every deployed SDK (JS, TanStack, Vercel provider, Python, PHP, Rust) and the dashboard
 * playground call this route and parse its wire format: flat errors ({error, message}), the
 * Cencori response superset (top-level content/provider/cost_usd/toolCalls beside OpenAI
 * choices), and {delta} SSE chunks. That shape is all that differs: the request runs through
 * the same handler and engine as /v1/responses and /v1/chat/completions
 * (lib/gateway/handler.ts, lib/gateway/engine.ts), so a feature can't reach one and miss another.
 */

import { NextRequest } from 'next/server';
import { handleCorsPreFlight } from '@/lib/gateway-middleware';
import { handleGatewayRequest } from '@/lib/gateway/handler';

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(req: NextRequest) {
    return handleGatewayRequest(req, 'cencori');
}
