import { NextRequest, NextResponse } from "next/server";
import { writeAuditLog } from "@/lib/audit-log";

/*
 * Stripe Connect events for organizations that bill their customers through
 * their own Stripe account (lib/stripe-connect.ts, lib/invoice-generation.ts).
 * Connect events name the connected account in `event.account`.
 */

type Admin = ReturnType<typeof import("@/lib/supabaseAdmin").createAdminClient>;

async function organizationOf(db: Admin, stripeAccountId: string): Promise<string | null> {
    const { data } = await db.from("stripe_connect_accounts").select("organization_id").eq("stripe_account_id", stripeAccountId).maybeSingle();
    return (data as { organization_id?: string } | null)?.organization_id ?? null;
}

/** Our invoice for a Stripe invoice, only if it belongs to that connected account's organization. */
async function ourInvoice(db: Admin, stripeInvoiceId: string, organizationId: string): Promise<string | null> {
    const { data } = await db
        .from("end_user_invoices")
        .select("id, projects!inner(organization_id)")
        .eq("stripe_invoice_id", stripeInvoiceId)
        .eq("projects.organization_id", organizationId)
        .maybeSingle();
    return (data as { id?: string } | null)?.id ?? null;
}

export async function POST(req: NextRequest) {
    const { getStripe, syncConnectAccountStatus } = await import("@/lib/stripe-connect");
    let event;
    try {
        const stripe = getStripe();
        const body = await req.text();
        const sig = req.headers.get("stripe-signature");
        if (!sig || !process.env.STRIPE_CONNECT_WEBHOOK_SECRET) {
            return NextResponse.json({ error: "Missing signature" }, { status: 400 });
        }
        event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_CONNECT_WEBHOOK_SECRET);
    } catch (error) {
        console.error("[StripeConnect] Bad webhook:", error);
        return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
    }

    try {
        const { createAdminClient } = await import("@/lib/supabaseAdmin");
        const db = createAdminClient();
        const connected = event.account ?? null;

        switch (event.type) {
            case "account.updated": {
                await syncConnectAccountStatus(event.data.object.id);
                break;
            }

            case "invoice.paid":
            case "invoice.voided":
            case "invoice.marked_uncollectible":
            case "invoice.payment_failed": {
                if (!connected) break;
                const organizationId = await organizationOf(db, connected);
                if (!organizationId) break;
                const stripeInvoice = event.data.object;
                const invoiceId = stripeInvoice.id ? await ourInvoice(db, stripeInvoice.id, organizationId) : null;
                if (!invoiceId) break;

                if (event.type === "invoice.paid") {
                    const { markInvoicePaid } = await import("@/lib/invoice-generation");
                    const paidAt = stripeInvoice.status_transitions?.paid_at
                        ? new Date(stripeInvoice.status_transitions.paid_at * 1000).toISOString()
                        : null;
                    await markInvoicePaid(db, invoiceId, paidAt);
                } else if (event.type === "invoice.voided") {
                    // Voided at Stripe: release the usage so it can be billed again.
                    await db.rpc("release_end_user_invoice", { p_invoice_id: invoiceId });
                } else if (event.type === "invoice.marked_uncollectible") {
                    await db.from("end_user_invoices").update({ status: "uncollectible" }).eq("id", invoiceId).neq("status", "paid");
                } else {
                    await db.from("end_user_invoices").update({ status: "overdue" }).eq("id", invoiceId).in("status", ["sent", "overdue"]);
                }

                writeAuditLog({
                    organizationId,
                    category: "billing",
                    action: "updated",
                    resourceType: "end_user_invoice",
                    resourceId: invoiceId,
                    actorType: "webhook",
                    description: `Customer invoice ${event.type.replace("invoice.", "").replace(/_/g, " ")} at Stripe`,
                    metadata: { stripe_invoice_id: stripeInvoice.id, stripe_account_id: connected },
                });
                break;
            }

            case "account.application.deauthorized": {
                // The organization disconnected Cencori from its Stripe account.
                // The account is `event.account`; the object is the Application.
                if (!connected) break;
                const { data } = await db
                    .from("stripe_connect_accounts")
                    .update({ status: "disconnected", charges_enabled: false, payouts_enabled: false, updated_at: new Date().toISOString() })
                    .eq("stripe_account_id", connected)
                    .select("organization_id")
                    .maybeSingle();
                const organizationId = (data as { organization_id?: string } | null)?.organization_id;
                if (organizationId) {
                    writeAuditLog({
                        organizationId,
                        category: "billing",
                        action: "deleted",
                        resourceType: "stripe_connect_account",
                        resourceId: connected,
                        actorType: "webhook",
                        description: `Stripe account disconnected: ${connected}`,
                        metadata: { stripe_account_id: connected },
                    });
                }
                break;
            }

            default:
                break;
        }

        return NextResponse.json({ received: true });
    } catch (error) {
        console.error("[StripeConnect] Webhook error:", error);
        return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
    }
}
