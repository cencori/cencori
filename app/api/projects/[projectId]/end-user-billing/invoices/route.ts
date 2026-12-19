import { getAuthUser } from "@/lib/auth/get-auth-user";
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { createServerClient } from '@/lib/supabaseServer';
import { generateInvoices, InvoiceError } from '@/lib/invoice-generation';

async function getProjectWithAdminAccess(projectId: string) {
    const supabase = await createServerClient();
    const { data: { user }, error: userError } = await getAuthUser(supabase);
    if (userError || !user) return { error: 'Unauthorized', status: 401 };

    const admin = createAdminClient();
    const { data: project } = await admin
        .from('projects')
        .select('id, organization_id, organizations!inner(owner_id)')
        .eq('id', projectId)
        .single();

    if (!project) return { error: 'Project not found', status: 404 };

    const ownerId = (project.organizations as { owner_id?: string } | null)?.owner_id || null;
    const isOwner = ownerId === user.id;

    if (!isOwner) {
        const { data: membership } = await admin
            .from('organization_members')
            .select('role')
            .eq('organization_id', project.organization_id)
            .eq('user_id', user.id)
            .maybeSingle();

        if (!membership || !['admin', 'owner'].includes(membership.role)) {
            return { error: 'Forbidden - Admin access required', status: 403 };
        }
    }

    return { project, user, admin };
}

// GET — list invoices for a project
export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
) {
    try {
        const { projectId } = await params;
        const result = await getProjectWithAdminAccess(projectId);
        if ('error' in result) {
            return NextResponse.json({ error: result.error }, { status: result.status });
        }

        const { admin } = result;
        const { searchParams } = new URL(req.url);
        const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10));
        const perPage = Math.min(100, Math.max(1, parseInt(searchParams.get('per_page') || '25', 10)));
        const status = searchParams.get('status') || null;
        const endUserId = searchParams.get('end_user_id') || null;
        const offset = (page - 1) * perPage;

        let query = admin
            .from('end_user_invoices')
            .select('*, end_users(external_id, display_name, email)', { count: 'exact' })
            .eq('project_id', projectId);

        if (status) {
            query = query.eq('status', status);
        }
        if (endUserId) {
            query = query.eq('end_user_id', endUserId);
        }

        query = query
            .order('created_at', { ascending: false })
            .range(offset, offset + perPage - 1);

        const { data: invoices, error, count } = await query;

        if (error) {
            console.error('[Invoices] GET error:', error);
            return NextResponse.json({ error: 'Failed to fetch invoices' }, { status: 500 });
        }

        return NextResponse.json({
            invoices: (invoices || []).map(inv => {
                const endUser = inv.end_users as { external_id: string; display_name: string | null; email: string | null } | null;
                return {
                    id: inv.id,
                    end_user_id: inv.end_user_id,
                    end_user_external_id: endUser?.external_id ?? null,
                    end_user_name: endUser?.display_name ?? endUser?.external_id ?? null,
                    end_user_email: endUser?.email ?? null,
                    stripe_invoice_id: inv.stripe_invoice_id,
                    period_start: inv.period_start,
                    period_end: inv.period_end,
                    total_requests: inv.total_requests,
                    total_tokens: inv.total_tokens,
                    currency: inv.currency ?? 'USD',
                    total: inv.total ?? inv.total_usd,
                    subtotal_usd: inv.subtotal_usd,
                    markup_usd: inv.markup_usd,
                    total_usd: inv.total_usd,
                    payment_provider: inv.payment_provider ?? (inv.stripe_invoice_id ? 'stripe' : null),
                    payment_url: inv.payment_url ?? null,
                    fee_charged_usd: inv.fee_charged_usd ?? null,
                    voided_at: inv.voided_at ?? null,
                    status: inv.status,
                    sent_at: inv.sent_at,
                    paid_at: inv.paid_at,
                    line_items: inv.line_items,
                    created_at: inv.created_at,
                };
            }),
            pagination: {
                page,
                per_page: perPage,
                total: count || 0,
                total_pages: Math.ceil((count || 0) / perPage),
            },
        });
    } catch (error) {
        console.error('[Invoices] GET error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// POST — generate invoices for a billing period
export async function POST(
    req: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
) {
    try {
        const { projectId } = await params;
        const result = await getProjectWithAdminAccess(projectId);
        if ('error' in result) {
            return NextResponse.json({ error: result.error }, { status: result.status });
        }

        const { project, user } = result;
        const body = await req.json().catch(() => ({}));
        const { period_start, period_end, end_user_ids } = body as Record<string, unknown>;
        const send = Boolean((body as Record<string, unknown>).send ?? (body as Record<string, unknown>).send_via_stripe);

        // No dates: the last complete period of the project's billing cycle.
        // Usage already on an invoice is never billed again, so overlapping
        // dates can't double-bill.
        let invoiceResult;
        try {
            invoiceResult = await generateInvoices({
                projectId,
                organizationId: project.organization_id,
                periodStart: typeof period_start === 'string' ? period_start : undefined,
                periodEnd: typeof period_end === 'string' ? period_end : undefined,
                endUserIds: Array.isArray(end_user_ids) ? end_user_ids.filter((id): id is string => typeof id === 'string') : undefined,
                send,
                actorId: user.id,
                actorEmail: user.email,
            });
        } catch (error) {
            if (error instanceof InvoiceError) return NextResponse.json({ error: error.message }, { status: error.status });
            throw error;
        }

        return NextResponse.json({
            period: invoiceResult.period,
            generated: invoiceResult.generated.length,
            skipped: invoiceResult.skipped.length,
            errors: invoiceResult.errors.length,
            invoices: invoiceResult.generated,
            skipped_details: invoiceResult.skipped,
            ...(invoiceResult.errors.length > 0 ? { error_details: invoiceResult.errors } : {}),
        }, { status: 201 });
    } catch (error) {
        const msg = error instanceof Error ? error.message : 'Internal server error';
        console.error('[Invoices] POST error:', error);
        return NextResponse.json({ error: msg }, { status: 500 });
    }
}
