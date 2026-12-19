/**
 * Managed connectors: the catalog's apps whose sign-in and tools Cencori runs for the customer
 * (behind it, Composio's 2,000+ toolkits). A customer uses them through the same connectors API as
 * any other: `GET /v1/connectors` lists them, `POST /v1/connections` + `/authorize` connect an
 * account with no OAuth app of their own, and manifest `connection_tools` grant their tools as
 * `conn__<connection>__<tool>`. Composio is never named to the customer.
 *
 * A connection is managed when its connector has a `composio_toolkit` and it was authorized
 * without the customer's own OAuth client. Its `metadata.managed` holds the toolkit and the
 * connected account (`account_id`); its tools are read live from the toolkit, not imported.
 */

import { createHash, randomUUID } from 'crypto';
import type { ConnectorOperation } from './connector-ops';
import {
    executeOwnerTool,
    listComposioTools,
    type ComposioApp,
    type ComposioAuth,
    type ConnectionOwner,
} from '@/lib/integrations/composio';

/** Composio's per-call cost (its published overage rate); customers pay it plus the usual markup. */
export const MANAGED_TOOL_CALL_COST_USD = 0.005;

/** What a managed connection keeps in `tool_connections.metadata.managed`. */
export interface ManagedState {
    toolkit: string;
    /** The connected account, once sign-in has started; null for apps that need no sign-in. */
    account_id: string | null;
    /** Where the browser goes after sign-in, for this attempt. */
    return_url?: string | null;
}

/** The catalog columns a connector needs for managed sign-in. */
export interface ManagedConnectorRow {
    slug: string;
    name: string;
    composio_toolkit?: string | null;
    composio_auth?: string | null;
    composio_scheme?: string | null;
}

/** Whether a connector can be connected through Cencori's managed sign-in. */
export function isManagedConnector(row: Partial<ManagedConnectorRow> | null | undefined): row is ManagedConnectorRow & { composio_toolkit: string } {
    return typeof row?.composio_toolkit === 'string' && row.composio_toolkit.length > 0;
}

/** The app as the Composio layer wants it, from the catalog row (no catalog fetch). */
export function managedApp(row: ManagedConnectorRow & { composio_toolkit: string }): ComposioApp {
    const auth = (['managed', 'key', 'none'].includes(row.composio_auth ?? '') ? row.composio_auth : 'managed') as ComposioAuth;
    return {
        id: row.composio_toolkit,
        name: row.name,
        logo: null,
        description: '',
        categories: [],
        tools: 0,
        auth,
        ...(row.composio_scheme ? { scheme: row.composio_scheme } : {}),
    };
}

/** A connection's managed state, when it has one. */
export function managedStateOf(metadata: unknown): ManagedState | null {
    const managed = (metadata as { managed?: unknown } | null)?.managed as Partial<ManagedState> | undefined;
    if (!managed || typeof managed.toolkit !== 'string' || !managed.toolkit) return null;
    return {
        toolkit: managed.toolkit,
        account_id: typeof managed.account_id === 'string' && managed.account_id ? managed.account_id : null,
        return_url: typeof managed.return_url === 'string' ? managed.return_url : null,
    };
}

/** Who a connection belongs to, from its row: the project, a tenant, or one end user. */
export function connectionOwner(row: { project_id: string; owner_type?: string | null; tenant_id?: string | null; external_user_id?: string | null }): ConnectionOwner {
    // Project-wide: every tenant's agents share it, so it carries no tenant or user.
    if (row.owner_type === 'platform') return { projectId: row.project_id };
    return { projectId: row.project_id, tenantId: row.tenant_id ?? null, externalUserId: row.external_user_id ?? null };
}

/**
 * The name a tool goes by in grants and in `conn__<connection>__<name>`: the toolkit's tool slug in
 * lower case, or, past the 40 characters a hosted name allows, its first 31 and a hash of the whole
 * (stable, so a grant made today still matches tomorrow).
 */
export function managedOperationName(tool: string): string {
    const name = tool.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    if (name.length <= 40) return name;
    const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
    return `${name.slice(0, 31)}_${hash}`;
}

/**
 * A managed app's tools as connector operations. The method stands for the tool's own risk hints,
 * so everything that classifies operations by method treats them correctly: read-only tools are
 * GET (run without asking), destructive ones DELETE, the rest POST (wait for approval).
 */
export async function managedOperations(toolkit: string): Promise<{ operations: ConnectorOperation[]; version: string | null }> {
    const { tools, version } = await listComposioTools(toolkit);
    return {
        version,
        operations: tools.map((tool) => ({
            name: managedOperationName(tool.name),
            method: tool.destructive ? 'DELETE' : tool.readOnly ? 'GET' : 'POST',
            path: '',
            description: tool.description,
            pathParams: [],
            parameters: tool.inputSchema,
            managed: { tool: tool.name, important: tool.important },
        })),
    };
}

export type ManagedToolResult = { ok: true; data: unknown } | { ok: false; error: string; signedOut?: boolean };

/**
 * Run one of a managed connection's tools for its owner, charged from credits when it succeeds
 * (Composio's per-call cost plus the usual markup) and refused with an empty balance, like any
 * other paid call. `reference` makes the charge idempotent (a retried dispatch is charged once).
 */
export async function runManagedTool(opts: {
    organizationId: string;
    owner: ConnectionOwner;
    state: ManagedState;
    tool: string;
    version?: string | null;
    args: Record<string, unknown>;
    reference?: string;
    /** The project's customer the call was for: billed on when the project charges its customers. */
    endUser?: { projectId: string; externalUserId: string | null | undefined; environment?: string | null } | null;
}): Promise<ManagedToolResult> {
    const { createAdminClient } = await import('@/lib/supabaseAdmin');
    const db = createAdminClient();
    const { data: org } = await db.from('organizations').select('subscription_tier').eq('id', opts.organizationId).maybeSingle();
    const tier = (org as { subscription_tier?: string | null } | null)?.subscription_tier ?? 'free';
    const { shouldEnforceProjectCredits, chargeProjectUsageCredits } = await import('@/lib/project-credit-billing');
    if (shouldEnforceProjectCredits(tier)) {
        const { getCreditsBalanceForGate, isCreditBalanceExhausted } = await import('@/lib/credits');
        if (isCreditBalanceExhausted(await getCreditsBalanceForGate(opts.organizationId))) {
            return { ok: false, error: 'The account is out of credits.' };
        }
    }
    try {
        const result = await executeOwnerTool({
            owner: opts.owner,
            toolkit: opts.state.toolkit,
            accountId: opts.state.account_id,
            tool: opts.tool,
            version: opts.version ?? null,
            args: opts.args,
        });
        if (!result.ok) return { ok: false, error: (result.error ?? 'unknown error').slice(0, 500) };
        const { withUsageMarkup } = await import('@/lib/billing/usage-markup');
        const reference = opts.reference ?? `connector:${randomUUID()}`;
        await chargeProjectUsageCredits(
            opts.organizationId,
            tier as never,
            withUsageMarkup(MANAGED_TOOL_CALL_COST_USD),
            `connectors/${opts.state.toolkit}`,
            reference,
        ).catch((error) => console.error('[connectors] charging a tool call failed', error instanceof Error ? error.message : error));
        const customer = opts.endUser?.externalUserId?.trim();
        if (opts.endUser && customer) {
            const { projectBillsEndUsers, meterEndUser } = await import('@/lib/end-user-billing');
            if (await projectBillsEndUsers(opts.endUser.projectId)) {
                meterEndUser({
                    projectId: opts.endUser.projectId,
                    externalUserId: customer,
                    ref: `connectors:${reference}`,
                    environment: opts.endUser.environment ?? undefined,
                    kind: 'platform',
                    meter: `connectors/${opts.state.toolkit}`,
                    providerCostUsd: MANAGED_TOOL_CALL_COST_USD,
                    costBasisUsd: withUsageMarkup(MANAGED_TOOL_CALL_COST_USD),
                });
            }
        }
        return { ok: true, data: result.data };
    } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 401 || status === 403) return { ok: false, error: 'The connected account needs signing in again.', signedOut: true };
        return { ok: false, error: (error instanceof Error ? error.message : 'unknown error').slice(0, 300) };
    }
}

/**
 * Re-read a managed connection's account from the provider and store where it stands (a sign-in
 * finished in a browser that never came back, or an account revoked since). Fires
 * `connection.active` on the way to active. Returns the row as stored; rows that are not managed,
 * or have no account yet, are returned as they were.
 */
export async function syncManagedStatus(
    supabase: { from: (table: string) => unknown },
    row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
    const state = managedStateOf(row.metadata);
    if (!state?.account_id) return row;
    const { ownerAccount, connectionStatusOf } = await import('@/lib/integrations/composio');
    let status: ReturnType<typeof connectionStatusOf>;
    try {
        status = connectionStatusOf(await ownerAccount(connectionOwner(row as { project_id: string }), state.account_id));
    } catch {
        return row;
    }
    if (status === row.status) return row;
    const table = supabase.from('tool_connections') as { update: (patch: Record<string, unknown>) => { eq: (col: string, value: string) => PromiseLike<unknown> } };
    const patch = { status, last_error: status === 'active' ? null : `The connected account is ${status}` };
    await table.update(patch).eq('id', row.id as string);
    if (status === 'active') {
        try {
            const { triggerWebhooks } = await import('@/lib/webhooks/trigger');
            const { withPrefix } = await import('./http');
            await triggerWebhooks(row.project_id as string, 'connection.active' as never, { connection_id: withPrefix('con', row.id as string), connector: row.connector_slug as string });
        } catch {
            // The stored status is the source of truth either way.
        }
    }
    return { ...row, ...patch };
}
