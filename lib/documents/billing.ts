import type { GatewayContext } from '@/lib/gateway-middleware';
import { chargePlatformUsageLater } from '@/lib/billing/platform-pricing';

/**
 * Charge the pages a document request read (meter vision.documents,
 * lib/billing/platform-pricing.ts), on top of any model the request used.
 * A document without pages (an image, plain text) counts as one page.
 * Only successful requests call this.
 */
export function chargeDocumentPages(ctx: GatewayContext, pageCount: number | null | undefined, endpoint: string): void {
    const pages = Number.isFinite(pageCount) && (pageCount as number) > 0 ? Math.floor(pageCount as number) : 1;
    chargePlatformUsageLater({
        organizationId: ctx.organizationId,
        meter: 'vision.documents',
        quantity: pages,
        reference: `${ctx.requestId}:vision.documents`,
        endpoint,
        projectId: ctx.projectId,
        apiKeyId: ctx.apiKeyId,
        tier: ctx.tier,
        endUserId: ctx.billedEndUserId,
        environment: ctx.environment,
    });
}
