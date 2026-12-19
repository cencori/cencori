import { chargePlatformUsage } from '@/lib/billing/platform-pricing';

/**
 * Charge WhatsApp messages a customer's agent handles (channels.whatsapp): each
 * message received from a customer and each message sent back. This is
 * Cencori's own per-message fee. Meta's fee for the conversation is not passed
 * on yet; that comes next.
 */
export async function chargeWhatsAppMessages(args: {
    organizationId: string;
    projectId: string;
    count: number;
    /** Unique to these messages, so a retried webhook never charges twice. */
    reference: string;
    direction: 'received' | 'sent';
    /** The project's customer (`wa:<number>`), billed on when the project charges its customers. */
    endUserId?: string | null;
}): Promise<number> {
    if (!args.organizationId || !(args.count > 0)) return 0;
    return chargePlatformUsage({
        organizationId: args.organizationId,
        meter: 'channels.whatsapp',
        quantity: args.count,
        reference: args.reference,
        endpoint: 'channels/whatsapp',
        detail: args.direction,
        projectId: args.projectId,
        endUserId: args.endUserId ?? null,
        environment: 'production',
    });
}
