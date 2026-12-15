/**
 * GET /api/mcp/oauth/client
 *
 * Cencori's client document (OAuth Client ID Metadata Documents), for MCP servers that register
 * no one but read the client's own description from its client_id, which is this address
 * (Chowdeck). Served on each Cencori site for that site: its client_id is this page's own
 * address, and it may send people back only to that site's MCP sign-in callbacks.
 */

import { NextRequest, NextResponse } from 'next/server';
import { mcpClientMetadata } from '@/lib/embedded/mcp-oauth';

export const dynamic = 'force-dynamic';

const HOST = /^[a-z0-9.-]+(:\d+)?$/i;

export function GET(request: NextRequest) {
    const host = (request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? '').split(',')[0].trim();
    // Served for https sites only: a server can't take an http client ID.
    if (!HOST.test(host) || /^(localhost|127\.|0\.0\.0\.0|\[)/.test(host) || host.endsWith('.localhost')) {
        return NextResponse.json({ error: 'not_found' }, { status: 404 });
    }
    return NextResponse.json(mcpClientMetadata(`https://${host.toLowerCase()}`), {
        headers: { 'Cache-Control': 'public, max-age=3600' },
    });
}
