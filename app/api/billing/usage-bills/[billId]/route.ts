/**
 * GET /api/billing/usage-bills/:billId?org=<slug>
 *
 * The PDF invoice for a paid usage bill (lib/billing/usage-bills.ts). Any
 * member of the organization can download it.
 */

import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/auth/get-auth-user';
import { createServerClient } from '@/lib/supabaseServer';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { renderBachsInvoicePdf, type InvoiceOrg } from '@/lib/billing/bachs-invoices';
import { composeUsageInvoice, type UsageBill } from '@/lib/billing/usage-bills';

export const runtime = 'nodejs';

const ORG_COLUMNS = 'id, slug, name, owner_id, billing_email, billing_address_line1, billing_address_line2, billing_city, billing_state, billing_zip, billing_country, billing_tax_id';
const notFound = () => NextResponse.json({ error: 'Invoice not found' }, { status: 404 });

export async function GET(req: NextRequest, ctx: { params: Promise<{ billId: string }> }) {
    const { billId } = await ctx.params;
    const orgSlug = req.nextUrl.searchParams.get('org');
    if (!orgSlug || !/^[0-9a-f-]{36}$/.test(billId)) return notFound();

    const supabase = await createServerClient();
    const { data: { user } } = await getAuthUser(supabase);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    // Read through the user's session so RLS hides orgs they don't belong to.
    const { data: org } = await supabase.from('organizations').select(ORG_COLUMNS).eq('slug', orgSlug).maybeSingle();
    if (!org) return notFound();
    if (org.owner_id !== user.id) {
        const { data: membership } = await supabase
            .from('organization_members')
            .select('role')
            .eq('organization_id', org.id)
            .eq('user_id', user.id)
            .maybeSingle();
        if (!membership) return notFound();
    }

    const { data: bill } = await createAdminClient().from('usage_bills').select('*')
        .eq('id', billId).eq('organization_id', org.id).eq('status', 'paid').maybeSingle();
    if (!bill) return notFound();

    const invoice = composeUsageInvoice(org as InvoiceOrg, bill as UsageBill);
    return new Response(renderBachsInvoicePdf(invoice), {
        headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="Cencori-Invoice-${invoice.number}.pdf"`,
            'Cache-Control': 'private, no-store',
        },
    });
}
