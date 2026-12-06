import { withLiveManagedAuth } from '@/lib/embedded/oauth';

/** The catalog columns read for a connector; the composio_* ones only to work out managed_auth. */
export const CONNECTOR_COLUMNS = 'slug, name, description, logo_url, categories, tools_count, auth_type, default_scopes, mcp_transport, risk_defaults, status, managed_auth, composio_toolkit';

/** A catalog row as customers see it: managed_auth as it stands here, internal columns left out. */
export function publicConnector(row: Record<string, unknown>): Record<string, unknown> {
    const live = withLiveManagedAuth(row as { slug?: unknown; managed_auth?: unknown; composio_toolkit?: unknown });
    const { composio_toolkit: _toolkit, ...rest } = live as Record<string, unknown>;
    void _toolkit;
    return { ...rest, categories: rest.categories ?? [], managed_auth: rest.managed_auth === true };
}
