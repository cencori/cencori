-- A warning before an organization's credits run out (lib/billing/low-credit-alert.ts):
-- an email to its owners and admins and a credits.low webhook, once each time the
-- balance falls to the level set here. NULL means the default ($1); 0 turns it off.
-- low_credit_alert_sent_at clears when the balance is back above the level.
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS low_credit_alert_usd numeric;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS low_credit_alert_sent_at timestamptz;
