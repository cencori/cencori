-- The organization's saved card for usage billing (docs: usage billing design,
-- 2026-12-13). Bachs keeps the card; this row keeps what Cencori needs to
-- bill without asking Bachs each time: which card is the default and what to
-- show for it. Filled from the payment_method.saved webhook and from the
-- console's card list (lib/billing/saved-cards.ts). Server-only.

CREATE TABLE IF NOT EXISTS public.billing_accounts (
    organization_id            uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
    bachs_customer_id          text,
    default_payment_method_id  text,
    card_brand                 text,
    card_last4                 text,
    card_exp_month             integer,
    card_exp_year              integer,
    card_currency              text,
    card_saved_at              timestamptz,
    created_at                 timestamptz NOT NULL DEFAULT now(),
    updated_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS billing_accounts_bachs_customer_idx ON public.billing_accounts (bachs_customer_id);

ALTER TABLE public.billing_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.billing_accounts FROM anon, authenticated;
GRANT ALL ON TABLE public.billing_accounts TO service_role;
