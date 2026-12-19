import { NextRequest, NextResponse } from 'next/server';
import { projectBillingAdmin } from '@/lib/end-user-billing-admin';
import { connectInvoicePayments, disconnectInvoicePayments, getInvoicePaymentAccount } from '@/lib/invoice-generation';
import { writeAuditLog } from '@/lib/audit-log';

type Params = { params: Promise<{ projectId: string }> };

/** The Paystack or Flutterwave account the project's customer invoices are paid into (Stripe is per organization). */
export async function GET(_req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await projectBillingAdmin(projectId);
    if ('error' in access) return NextResponse.json({ error: access.error }, { status: access.status });
    const account = await getInvoicePaymentAccount(access.admin, projectId);
    if (!account) return NextResponse.json({ connected: false });
    return NextResponse.json({ connected: true, provider: account.provider, mode: account.mode, currency: account.currency, connected_at: account.connected_at });
}

/** Connect with the account's secret key: { provider: "paystack" | "flutterwave", secret_key }. */
export async function POST(req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await projectBillingAdmin(projectId);
    if ('error' in access) return NextResponse.json({ error: access.error }, { status: access.status });
    const body = (await req.json().catch(() => ({}))) as { provider?: unknown; secret_key?: unknown };
    if (body.provider !== 'paystack' && body.provider !== 'flutterwave') {
        return NextResponse.json({ error: 'provider must be paystack or flutterwave' }, { status: 400 });
    }
    if (typeof body.secret_key !== 'string' || !body.secret_key.trim()) {
        return NextResponse.json({ error: 'secret_key is required' }, { status: 400 });
    }
    const result = await connectInvoicePayments(access.admin, {
        projectId,
        organizationId: access.project.organization_id,
        provider: body.provider,
        secretKey: body.secret_key,
    });
    if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status });
    writeAuditLog({
        organizationId: access.project.organization_id,
        projectId,
        category: 'billing',
        action: 'created',
        resourceType: 'end_user_payment_account',
        resourceId: projectId,
        actorId: access.user.id,
        actorEmail: access.user.email ?? null,
        actorType: 'user',
        description: `Connected ${result.account.provider} (${result.account.mode}) for customer invoices`,
    });
    return NextResponse.json({ connected: true, ...result.account });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
    const { projectId } = await params;
    const access = await projectBillingAdmin(projectId);
    if ('error' in access) return NextResponse.json({ error: access.error }, { status: access.status });
    await disconnectInvoicePayments(access.admin, projectId);
    writeAuditLog({
        organizationId: access.project.organization_id,
        projectId,
        category: 'billing',
        action: 'deleted',
        resourceType: 'end_user_payment_account',
        resourceId: projectId,
        actorId: access.user.id,
        actorEmail: access.user.email ?? null,
        actorType: 'user',
        description: 'Disconnected the customer invoice payment account',
    });
    return NextResponse.json({ connected: false });
}
