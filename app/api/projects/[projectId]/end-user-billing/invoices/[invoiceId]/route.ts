import { NextRequest, NextResponse } from 'next/server';
import { projectBillingAdmin } from '@/lib/end-user-billing-admin';
import { checkInvoicePayment, markInvoicePaid, sendInvoice, voidInvoice } from '@/lib/invoice-generation';
import { writeAuditLog } from '@/lib/audit-log';

type Params = { params: Promise<{ projectId: string; invoiceId: string }> };

/**
 * One action on a customer invoice: { action: "send" | "void" | "mark_paid" | "check" }.
 * send: email it for payment (Stripe, Paystack or Flutterwave). void: cancel an
 * unpaid one and put its usage back to bill again. mark_paid: paid outside
 * Cencori. check: ask Paystack/Flutterwave whether it was paid.
 */
export async function POST(req: NextRequest, { params }: Params) {
    const { projectId, invoiceId } = await params;
    const access = await projectBillingAdmin(projectId);
    if ('error' in access) return NextResponse.json({ error: access.error }, { status: access.status });
    const { admin, project, user } = access;

    const { data: invoice } = await admin.from('end_user_invoices').select('id').eq('id', invoiceId).eq('project_id', projectId).maybeSingle();
    if (!invoice) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 });

    const body = await req.json().catch(() => ({}));
    const action = (body as { action?: unknown }).action;

    let outcome: { ok: boolean; message?: string; payment_url?: string | null; status?: string };
    switch (action) {
        case 'send': {
            const sent = await sendInvoice(admin, invoiceId, project.organization_id);
            outcome = sent.ok ? { ok: true, status: 'sent', payment_url: sent.paymentUrl } : { ok: false, message: sent.message };
            break;
        }
        case 'void': {
            const voided = await voidInvoice(admin, invoiceId, project.organization_id);
            outcome = voided.ok
                ? { ok: true, status: 'void', message: voided.released ? 'Voided. Its usage will be on the next invoice.' : "Voided. Its payment link can't be cancelled, so its usage stays on it; if the customer still pays, it will show as paid." }
                : { ok: false, message: voided.message };
            break;
        }
        case 'mark_paid': {
            const marked = await markInvoicePaid(admin, invoiceId);
            outcome = marked ? { ok: true, status: 'paid' } : { ok: false, message: 'Only a draft, sent or overdue invoice can be marked paid.' };
            break;
        }
        case 'check': {
            const state = await checkInvoicePayment(admin, invoiceId);
            outcome = { ok: true, status: state === 'paid' ? 'paid' : undefined, message: state === 'paid' ? 'Paid.' : state === 'unpaid' ? 'Not paid yet.' : "Couldn't check with the payment provider." };
            break;
        }
        default:
            return NextResponse.json({ error: 'action must be send, void, mark_paid or check' }, { status: 400 });
    }

    if (outcome.ok && action !== 'check') {
        writeAuditLog({
            organizationId: project.organization_id,
            projectId,
            category: 'billing',
            action: 'updated',
            resourceType: 'end_user_invoice',
            resourceId: invoiceId,
            actorId: user.id,
            actorEmail: user.email ?? null,
            actorType: 'user',
            description: `Customer invoice ${action === 'mark_paid' ? 'marked paid' : action === 'void' ? 'voided' : 'sent'}`,
        });
    }
    return NextResponse.json(outcome.ok ? outcome : { error: outcome.message }, { status: outcome.ok ? 200 : 422 });
}
