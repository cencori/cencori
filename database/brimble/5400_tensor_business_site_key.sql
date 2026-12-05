-- The key a site Tensor builds for a business uses to reach it (app/api/business/[key]/[action]):
-- its products and services, free slots, orders, bookings and "I've paid". Public, like a
-- publishable key: it sits in the site's page. It only ever lets a visitor do what a customer
-- can (see prices, order, book, say they paid); prices come from the business, never the site,
-- and nothing is confirmed paid but by the owner.
--
-- Applied once by scripts/brimble-apply-sql.mjs before a deploy starts.

alter table public.tensor_project_businesses add column if not exists site_key text unique;
