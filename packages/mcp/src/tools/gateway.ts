import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PlatformClient, MetricsPeriod } from '../client.js';
import type { McpCapabilities } from '../config.js';
import { jsonResult, READ_ONLY_ANNOTATIONS, WRITE_ANNOTATIONS } from './shared.js';

interface SpendingCap {
    cap_usd: number | null;
    spend_usd: number;
    period?: string | null;
    period_ends?: string | null;
    cap_reached?: boolean;
}

/**
 * Models, metrics, health, quota and Cost Control. Reads always register;
 * set_spending_cap needs CENCORI_MCP_WRITE and can only tighten the cap:
 * an agent never raises or removes the limit on its own spending.
 */
export function registerGatewayTools(server: McpServer, client: PlatformClient, caps: McpCapabilities): void {
    server.registerTool(
        'list_models',
        {
            title: 'List Cencori gateway models',
            description: 'List models available through the Cencori gateway for the authenticated project.',
            inputSchema: {},
            annotations: READ_ONLY_ANNOTATIONS,
        },
        async () => {
            const models = await client.listModels();
            return jsonResult(models);
        },
    );

    server.registerTool(
        'get_metrics',
        {
            title: 'Get Cencori gateway metrics',
            description:
                'Get gateway usage metrics for the authenticated project, including requests, cost, tokens, latency, and model/provider breakdowns.',
            inputSchema: {
                period: z
                    .enum(['1h', '24h', '7d', '30d', 'mtd'])
                    .optional()
                    .describe('Metrics time window. Allowed values: 1h, 24h, 7d, 30d, mtd.'),
            },
            annotations: READ_ONLY_ANNOTATIONS,
        },
        async ({ period }) => {
            const metrics = await client.getMetrics(period as MetricsPeriod | undefined);
            return jsonResult(metrics);
        },
    );

    server.registerTool(
        'get_health',
        {
            title: 'Get Cencori gateway health',
            description: 'Check gateway/platform health for the authenticated project.',
            inputSchema: {},
            annotations: READ_ONLY_ANNOTATIONS,
        },
        async () => jsonResult(await client.get('/v1/health')),
    );

    server.registerTool(
        'check_quota',
        {
            title: 'Check billing quota',
            description: 'Check remaining quota/credits and usage limits for the authenticated project.',
            inputSchema: {},
            annotations: READ_ONLY_ANNOTATIONS,
        },
        async () => jsonResult(await client.get('/v1/billing/check-quota')),
    );

    server.registerTool(
        'get_spending_cap',
        {
            title: 'Get the monthly spending cap',
            description:
                "Cost Control: the organization's monthly spending cap (cap_usd, null when there is none), what has been spent this month (spend_usd), when the month ends, and whether the cap is reached. At 100% paid calls are refused with spending_cap_reached. Needs a secret key.",
            inputSchema: {},
            annotations: READ_ONLY_ANNOTATIONS,
        },
        async () => jsonResult(await client.get('/v1/billing/spending-cap')),
    );

    if (caps.write) {
        server.registerTool(
            'set_spending_cap',
            {
                title: 'Tighten the monthly spending cap',
                description:
                    'Cost Control: set a monthly spending cap where there is none, or lower the current one (USD). It only tightens: raising or removing a cap is a billing decision for a person in the dashboard (see how_to_manage_billing). Owners and admins are emailed at 50, 80 and 100%; at 100% paid calls are refused until the month ends. Needs a secret key.',
                inputSchema: {
                    cap_usd: z.number().positive().max(1_000_000).describe('The new monthly cap in USD. Must be below the current cap, if there is one.'),
                },
                annotations: WRITE_ANNOTATIONS,
            },
            async ({ cap_usd }) => {
                const current = await client.get<SpendingCap>('/v1/billing/spending-cap');
                const next = Math.round(cap_usd * 100) / 100;
                if (current.cap_usd !== null && next >= current.cap_usd) {
                    return jsonResult({
                        changed: false,
                        reason: `The cap is ${current.cap_usd} USD. This tool only lowers it; raising a cap is a billing decision for a person in the Cencori dashboard (Billing, Spending cap).`,
                        current,
                    });
                }
                const updated = await client.put<SpendingCap>('/v1/billing/spending-cap', { cap_usd: next });
                return jsonResult({ changed: true, previous_cap_usd: current.cap_usd, ...updated });
            },
        );
    }
}
