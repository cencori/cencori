-- Card subscriptions on Bachs that an organization replaced by paying for Pro in naira.
-- Their webhooks are ignored, and each is canceled at Bachs so the card is never charged for the
-- same Pro (retried hourly until Bachs confirms). See lib/billing/retired-subscriptions.ts.
CREATE TABLE IF NOT EXISTS public.retired_card_subscriptions (
    subscription_id text PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    retired_at      timestamptz NOT NULL DEFAULT now(),
    canceled_at     timestamptz
);
ALTER TABLE public.retired_card_subscriptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.retired_card_subscriptions FROM anon, authenticated;
GRANT ALL ON public.retired_card_subscriptions TO service_role;
