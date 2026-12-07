import { COMPOSIO_OAUTH_CALLBACK } from '@/lib/integrations/composio';

/**
 * Where a provider (Google, Slack…) sends someone back after they sign in to
 * an app through one of our own OAuth apps. That's the redirect URI registered
 * with the provider, so the consent screen shows a cencori.com address. It
 * only forwards the answer, untouched, to Composio, which exchanges the code
 * and then sends the person on to /api/integrations/connected.
 *
 * Nothing is read, exchanged or logged here: the query carries the one-time
 * code. The destination is fixed, never taken from the request.
 */
export function GET(request: Request) {
    const { search } = new URL(request.url);
    return new Response(null, {
        status: 302,
        headers: {
            Location: `${COMPOSIO_OAUTH_CALLBACK}${search}`,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer',
        },
    });
}
