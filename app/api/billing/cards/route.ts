/**
 * The organization's saved cards, for the console's Billing page.
 *
 * GET    /api/billing/cards?orgId=…                        The cards (any member).
 * POST   /api/billing/cards { orgId }                      A Bachs checkout that saves a USD card at $0.
 * PATCH  /api/billing/cards { orgId, paymentMethodId }     Make that card the default.
 * DELETE /api/billing/cards { orgId, paymentMethodId }     Remove that card.
 *
 * Changes are for owners and admins. Bachs keeps the cards; see lib/billing/saved-cards.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { getAuthUser } from "@/lib/auth/get-auth-user";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { createServerClient } from "@/lib/supabaseServer";
import { resolveConsoleBaseUrl } from "@/lib/auth-redirect";
import { resolvePublicOrigin } from "@/lib/public-origin";
import { ensureBachsCustomer } from "@/lib/billing/bachs-plans";
import { makeDefaultCard, recordedCards, removeCard, startCardSetup, syncSavedCards } from "@/lib/billing/saved-cards";

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
const ok = (body: unknown) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });

type Org = { id: string; slug: string; name: string | null; owner_id: string; billing_email: string | null; bachs_customer_id: string | null };

async function authorize(orgId: string | null) {
  if (!orgId) return { error: fail("Choose an organization") };
  const supabase = await createServerClient();
  const { data: { user }, error: userError } = await getAuthUser(supabase);
  if (userError || !user?.email) return { error: fail("Unauthorized", 401) };

  const admin = createAdminClient();
  const { data: org, error: orgError } = await admin
    .from("organizations")
    .select("id, slug, name, owner_id, billing_email, bachs_customer_id")
    .eq("id", orgId)
    .maybeSingle();
  if (orgError || !org) return { error: fail("Organization not found", 404) };

  let role: string | null = (org as Org).owner_id === user.id ? "owner" : null;
  if (!role) {
    const { data: membership, error } = await admin
      .from("organization_members")
      .select("role")
      .eq("organization_id", orgId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (error) return { error: fail("Could not verify billing permissions", 500) };
    role = (membership as { role?: string } | null)?.role ?? null;
  }
  if (!role) return { error: fail("Forbidden", 403) };
  return { admin, org: org as Org, user, canManage: role === "owner" || role === "admin" };
}

async function body(req: NextRequest) {
  return ((await req.json().catch(() => null)) ?? {}) as { orgId?: unknown; paymentMethodId?: unknown };
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

export async function GET(req: NextRequest) {
  const auth = await authorize(req.nextUrl.searchParams.get("orgId"));
  if ("error" in auth) return auth.error;
  if (!auth.org.bachs_customer_id) return ok({ cards: [], canManage: auth.canManage });
  try {
    const cards = await syncSavedCards(auth.org.id, auth.org.bachs_customer_id, auth.admin);
    return ok({ cards, canManage: auth.canManage });
  } catch (error) {
    // Bachs couldn't be read: show the card we have on record, and still let them add one.
    console.error("[Cards] Could not list cards:", error);
    try {
      return ok({ cards: await recordedCards(auth.org.id, auth.admin), canManage: auth.canManage });
    } catch (recordError) {
      console.error("[Cards] Could not read the recorded card:", recordError);
      return fail("Could not load your cards. Try again shortly.", 502);
    }
  }
}

export async function POST(req: NextRequest) {
  const auth = await authorize(str((await body(req)).orgId));
  if ("error" in auth) return auth.error;
  if (!auth.canManage) return fail("Only organization owners and admins can add a card", 403);
  try {
    const customerId = await ensureBachsCustomer(auth.admin, auth.org, {
      email: auth.user.email!,
      name: auth.user.user_metadata?.full_name || auth.user.email!.split("@")[0],
    });
    const returnUrl = new URL(`/${auth.org.slug}/~/billing`, resolveConsoleBaseUrl(resolvePublicOrigin(req))).toString();
    const url = await startCardSetup({ organizationId: auth.org.id, organizationSlug: auth.org.slug, customerId, returnUrl });
    return ok({ url });
  } catch (error) {
    console.error("[Cards] Card setup checkout failed:", error);
    return fail("Adding a card is temporarily unavailable. Please try again.", 502);
  }
}

async function change(req: NextRequest, action: "default" | "remove") {
  const input = await body(req);
  const paymentMethodId = str(input.paymentMethodId);
  const auth = await authorize(str(input.orgId));
  if ("error" in auth) return auth.error;
  if (!auth.canManage) return fail("Only organization owners and admins can change cards", 403);
  if (!paymentMethodId || !auth.org.bachs_customer_id) return fail("Choose a card");
  try {
    // Bachs scopes the card to the customer, so another organization's card id fails there.
    const cards = action === "default"
      ? await makeDefaultCard(auth.org.id, auth.org.bachs_customer_id, paymentMethodId, auth.admin)
      : await removeCard(auth.org.id, auth.org.bachs_customer_id, paymentMethodId, auth.admin);
    return ok({ cards, canManage: true });
  } catch (error) {
    console.error(`[Cards] Could not ${action} card:`, error);
    return fail("Could not change the card. Try again shortly.", 502);
  }
}

export async function PATCH(req: NextRequest) {
  return change(req, "default");
}

export async function DELETE(req: NextRequest) {
  return change(req, "remove");
}
