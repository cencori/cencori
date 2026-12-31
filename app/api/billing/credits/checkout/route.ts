import { getAuthUser } from "@/lib/auth/get-auth-user";
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabaseServer';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { createCheckoutSession, CREDIT_TOPUP_PACKS } from '@/lib/bachsClient';
import { ensureStripeCustomer, topupCheckout } from '@/lib/billing/stripe';
import { resolvePublicOrigin } from '@/lib/public-origin';
import { NGN_TOPUP_MAX, NGN_TOPUP_MIN, parseNgnTopupAmount } from '@/lib/billing/credit-pricing';
import { resolveConsoleBaseUrl } from '@/lib/auth-redirect';

export async function POST(req: NextRequest) {
  const supabase = await createServerClient();
  const {
    data: { user },
  } = await getAuthUser(supabase);
  if (!user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const orgId = body.orgId;

  // Two ways to buy: any naira amount (`amountNgn`, a product-less Bachs
  // checkout for exactly that amount), or a fixed dollar pack on Stripe.
  const isNairaTopup = body.amountNgn !== undefined && body.amountNgn !== null;
  const amountNgn = isNairaTopup ? parseNgnTopupAmount(body.amountNgn) : null;
  const pack = isNairaTopup ? undefined : CREDIT_TOPUP_PACKS.find((one) => one.label.toLowerCase() === body.pack);

  if (!orgId) {
    return NextResponse.json({ error: 'Missing organization' }, { status: 400 });
  }
  if (isNairaTopup && amountNgn === null) {
    return NextResponse.json(
      {
        error: `Enter a whole naira amount from ₦${NGN_TOPUP_MIN.toLocaleString('en-NG')} to ₦${NGN_TOPUP_MAX.toLocaleString('en-NG')}`,
      },
      { status: 400 }
    );
  }
  if (!isNairaTopup && !pack) {
    return NextResponse.json(
      { error: 'Select a configured credit pack' },
      { status: 400 }
    );
  }

  const { data: member, error: memberError } = await supabase
    .from('organization_members')
    .select('organization_id')
    .eq('organization_id', orgId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (memberError) {
    console.error('[Credits Checkout] Membership check error:', memberError);
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  if (!member) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { data: organization, error: orgError } = await supabase
    .from('organizations')
    .select('id, slug, name, billing_email')
    .eq('id', orgId)
    .maybeSingle();

  if (orgError || !organization?.slug) {
    return NextResponse.json({ error: 'Organization not found' }, { status: 404 });
  }

  const successUrl = new URL(`/${organization.slug}/~/billing`, resolveConsoleBaseUrl(resolvePublicOrigin(req)));
  const cancelUrl = new URL(successUrl);
  cancelUrl.searchParams.set('checkout', 'cancelled');

  const buyer = {
    email: user.email,
    name: user.user_metadata?.full_name || user.email.split('@')[0] || 'Customer',
  };

  try {
    if (pack) {
      const admin = createAdminClient();
      const { data: customer, error } = await admin.from('organizations').select('stripe_customer_id').eq('id', orgId).single();
      if (error) throw error;
      const checkoutUrl = await topupCheckout({
        customerId: await ensureStripeCustomer(admin, { ...organization, ...customer }, buyer),
        organizationId: orgId,
        pack: pack.label.toLowerCase(),
        amountCents: pack.price,
        successUrl: successUrl.toString(),
        cancelUrl: cancelUrl.toString(),
      });
      return NextResponse.json({ checkoutUrl });
    }

    const session = await createCheckoutSession({
      // The webhook credits from the amount Bachs reports as paid, never
      // from this request, so the client can't inflate the grant.
      pricing: { currency: 'NGN', price_type: 'fixed' as const, amount: `${amountNgn}.00` },
      billing_currency: 'NGN',
      customer: buyer,
      success_url: successUrl.toString(),
      cancel_url: cancelUrl.toString(),
      metadata: { org_id: orgId, purchase_type: 'credits_topup_ngn', amount_ngn: String(amountNgn) },
    });

    return NextResponse.json({ checkoutUrl: session.checkout_url });
  } catch (err) {
    console.error('[Credits Checkout] Could not open checkout:', err);
    return NextResponse.json(
      { error: "Couldn't open checkout. Try again in a moment." },
      { status: 502 }
    );
  }
}
