/**
 * A business's connection for the sites Tensor builds for it (lib/tensor-business.ts tells
 * Tensor how to use it). Public, called from the site's pages, with the business's site key:
 *
 *   GET  /api/business/:key/info               name, currency, products, services
 *   GET  /api/business/:key/slots?service=&day=YYYY-MM-DD   free start times that day
 *   POST /api/business/:key/order  { items: [{ product_id, quantity, option }], name, phone, email?, delivery?, note? }
 *   POST /api/business/:key/book   { service, start: "YYYY-MM-DDTHH:MM", name, phone, note? }
 *   POST /api/business/:key/paid   { reference }         the buyer says they sent the transfer
 *   GET  /api/business/:key/status?order=ORD-… | ?booking=<id>
 *
 * Only what a customer can do. Prices and stock come from the business (Studio's catalog and
 * appointment book), never from the site; payment is a bank transfer into the business's own
 * account with a reference, and it counts as paid only when the owner confirms it.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';

const CORS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
};
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CORS });
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

type Context = { params: Promise<{ key: string; action: string }> };
type Business = { projectId: string; name: string; agentId: string; agentName: string };

async function businessOf(key: string): Promise<Business | null> {
    if (!/^bk_[A-Za-z0-9_-]{20,40}$/.test(key)) return null;
    const db = createAdminClient();
    const { data } = await db.from('tensor_project_businesses').select('project_id, agent_id, organizations(name)').eq('site_key', key).maybeSingle();
    if (!data?.agent_id) return null;
    const { data: agent } = await db.from('agents').select('id, name').eq('id', data.agent_id).maybeSingle();
    if (!agent) return null;
    const org = data.organizations as unknown as { name: string } | { name: string }[] | null;
    return { projectId: data.project_id as string, name: (Array.isArray(org) ? org[0]?.name : org?.name) ?? '', agentId: agent.id as string, agentName: agent.name as string };
}

/**
 * Per visitor, and per business as a whole: a visitor can name any address in x-forwarded-for, so
 * the business's own limit is what bounds a flood of orders to one business.
 */
async function limited(req: NextRequest, key: string, kind: 'read' | 'write'): Promise<boolean> {
    const { checkCustomRateLimit } = await import('@/lib/rate-limit');
    const ip = req.headers.get('x-real-ip')?.trim() || req.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || 'unknown';
    const [visitor, business] = await Promise.all([
        checkCustomRateLimit(`business-site:${kind}:${key}:${ip}`, kind === 'read' ? 120 : 20, 600).catch(() => ({ allowed: true })),
        checkCustomRateLimit(`business-site:${kind}:${key}`, kind === 'read' ? 3000 : 200, 3600).catch(() => ({ allowed: true })),
    ]);
    return !visitor.allowed || !business.allowed;
}

/** A failure inside still answers as this route does (with its CORS headers), never a bare 500. */
async function guarded(run: () => Promise<NextResponse>): Promise<NextResponse> {
    try {
        return await run();
    } catch (error) {
        console.error('[business-site] failed', error instanceof Error ? error.message : error);
        return reply({ error: 'Something went wrong. Try again in a moment.' }, 500);
    }
}

export async function OPTIONS() {
    return new NextResponse(null, { status: 204, headers: CORS });
}

export async function GET(req: NextRequest, context: Context) {
    return guarded(() => read(req, context));
}

async function read(req: NextRequest, context: Context): Promise<NextResponse> {
    const { key, action } = await context.params;
    const business = await businessOf(key);
    if (!business) return reply({ error: 'Unknown business.' }, 404);
    if (await limited(req, key, 'read')) return reply({ error: 'Too many requests. Wait a few minutes.' }, 429);
    const db = createAdminClient();

    if (action === 'info') {
        const [{ getCatalog }, { getSchedule }] = await Promise.all([import('@/lib/embedded/catalog'), import('@/lib/studio/schedule')]);
        const [catalog, schedule] = await Promise.all([getCatalog(db, business.projectId, business.agentId), getSchedule(db, business.projectId)]);
        return reply({
            name: business.name,
            currency: catalog?.metadata.currency ?? 'NGN',
            products: (catalog?.metadata.products ?? [])
                .filter((product) => product.available)
                .map(({ id, name, price, description, options, stock }) => ({ id, name, price, description, options: options || null, sold_out: stock === 0 })),
            services: (schedule?.settings.services ?? []).map(({ id, name, minutes, price }) => ({ id, name, minutes, price })),
        });
    }

    if (action === 'slots') {
        const [{ getSchedule, appointmentsOf }, slots, { listBookings }, { businessTimeZone }] = await Promise.all([
            import('@/lib/studio/schedule'),
            import('@/lib/studio/schedule-slots'),
            import('@/lib/embedded/bookings'),
            import('@/lib/studio/business-zone'),
        ]);
        const [schedule, bookings, timeZone] = await Promise.all([getSchedule(db, business.projectId), listBookings(db, business.projectId), businessTimeZone(db, business.projectId)]);
        if (!schedule?.settings.services.length) return reply({ error: 'This business takes no bookings.' }, 404);
        const service = slots.findService(schedule.settings.services, req.nextUrl.searchParams.get('service'));
        if (!service) return reply({ error: 'No such service.' }, 404);
        const day = slots.parseDay(req.nextUrl.searchParams.get('day'));
        if (!day) return reply({ error: 'Give day as YYYY-MM-DD.' }, 400);
        const free = slots.freeSlots({ settings: schedule.settings, service, day, timeZone, appointments: appointmentsOf(bookings) });
        // Each as the business's local "YYYY-MM-DDTHH:MM", ready to send back to book.
        const local = (at: Date) => {
            const part = Object.fromEntries(
                new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
                    .formatToParts(at)
                    .map((item) => [item.type, item.value]),
            );
            return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
        };
        return reply({ service: service.name, day: req.nextUrl.searchParams.get('day'), time_zone: timeZone, starts: free.map(local) });
    }

    if (action === 'status') {
        const order = text(req.nextUrl.searchParams.get('order'), 40);
        const booking = text(req.nextUrl.searchParams.get('booking'), 64);
        if (order) {
            const { getProjectCatalog } = await import('@/lib/embedded/catalog');
            const found = (await getProjectCatalog(db, business.projectId))?.metadata.orders.find((item) => item.id === order);
            return found ? reply({ order: found.id, status: found.status, paid: Boolean(found.paid_at) }) : reply({ error: 'No such order.' }, 404);
        }
        if (booking) {
            const { listBookings } = await import('@/lib/embedded/bookings');
            const found = (await listBookings(db, business.projectId)).find((item) => item.id === booking);
            return found
                ? reply({ booking: found.id, status: found.status, deposit_paid: Boolean(found.deposit_due?.paid_at), said_sent: Boolean(found.deposit_due?.claimed_at) })
                : reply({ error: 'No such booking.' }, 404);
        }
        return reply({ error: 'Say which order or booking.' }, 400);
    }
    return reply({ error: 'Not found.' }, 404);
}

export async function POST(req: NextRequest, context: Context) {
    return guarded(() => write(req, context));
}

/** The most of one item a site order takes; more is for the business to arrange itself. */
const SITE_QUANTITY_MAX = 50;

async function write(req: NextRequest, context: Context): Promise<NextResponse> {
    const { key, action } = await context.params;
    const business = await businessOf(key);
    if (!business) return reply({ error: 'Unknown business.' }, 404);
    if (await limited(req, key, 'write')) return reply({ error: 'Too many tries. Wait a few minutes.' }, 429);
    const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const db = createAdminClient();
    const name = text(body.name, 100);
    const { phoneDigits } = await import('@/lib/studio/schedule');
    const phone = phoneDigits(body.phone);

    if (action === 'order') {
        if (!name || !phone) return reply({ error: 'Give your name and WhatsApp number.' }, 400);
        const items = (Array.isArray(body.items) ? body.items : [])
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
            .slice(0, 20);
        if (!items.length) return reply({ error: 'Choose at least one item.' }, 400);
        if (items.some((item) => Number(item.quantity ?? 1) > SITE_QUANTITY_MAX)) return reply({ error: `At most ${SITE_QUANTITY_MAX} of one item per order.` }, 400);
        const { placeOrder } = await import('@/lib/embedded/catalog');
        const placed = await placeOrder(
            { db, projectId: business.projectId, agentId: business.agentId, agentName: business.agentName, surface: 'site', conversationId: null },
            {
                items: items as Array<{ product_id?: unknown; quantity?: unknown; option?: unknown }>,
                customer_name: `${name} · +${phone}`,
                delivery: text(body.delivery, 300) || null,
                note: text(body.note, 500) || null,
                email: text(body.email, 200) || null,
                // Anyone can order from a site: only an order to be paid now is taken, so none holds stock unpaid.
                requirePayment: true,
            },
        );
        if (!placed.ok) return reply({ error: placed.message }, 409);
        await import('@/lib/studio/people').then(({ notePerson }) => notePerson(db, business.projectId, { phone, name, source: 'site' })).catch(() => undefined);
        return reply({
            order: placed.order.id,
            total: placed.order.total,
            currency: placed.order.currency,
            status: placed.order.status,
            ...(placed.transfer ? { pay: { by: 'transfer', instructions: placed.transfer.instructions, reference: placed.transfer.reference } } : {}),
            ...(placed.link ? { pay: { by: 'link', link: placed.link } } : {}),
        });
    }

    if (action === 'book') {
        if (!name || !phone) return reply({ error: 'Give your name and WhatsApp number.' }, 400);
        const [schedule, { businessTimeZone }, { parseStart }] = await Promise.all([import('@/lib/studio/schedule'), import('@/lib/studio/business-zone'), import('@/lib/studio/schedule-slots')]);
        const start = parseStart(body.start, await businessTimeZone(db, business.projectId));
        if (!start) return reply({ error: 'Give start as YYYY-MM-DDTHH:MM, the business\'s local time.' }, 400);
        const booked = await schedule.bookAppointment(
            { db, projectId: business.projectId, agentId: business.agentId, agentName: business.agentName, surface: 'conversation' },
            { service: body.service, start, name, phone, note: text(body.note, 500) || null },
        );
        if (!booked.ok) return reply({ error: booked.message }, 409);
        await import('@/lib/studio/people').then(({ notePerson }) => notePerson(db, business.projectId, { phone, name, source: 'booking' })).catch(() => undefined);
        return reply({
            booking: booked.booking.id,
            status: booked.booking.status,
            ...(booked.payment?.kind === 'transfer'
                ? { deposit: { by: 'transfer', amount: booked.payment.amount, instructions: booked.payment.instructions, reference: booked.booking.deposit_due?.reference ?? null, held_minutes: booked.heldMinutes } }
                : booked.payment?.kind === 'link'
                  ? { deposit: { by: 'link', amount: booked.payment.amount, link: booked.payment.link, held_minutes: booked.heldMinutes } }
                  : {}),
        });
    }

    if (action === 'paid') {
        // The buyer says they sent it: a claim. The owner is asked to check; only they confirm it.
        const reference = text(body.reference, 40).toUpperCase();
        // Each claim tells the owner: a few per reference an hour, however many visitors send it.
        const { checkCustomRateLimit } = await import('@/lib/rate-limit');
        const perReference = await checkCustomRateLimit(`business-site:paid:${key}:${reference}`, 3, 3600).catch(() => ({ allowed: true }));
        if (!perReference.allowed) return reply({ error: 'Already sent to the business. It confirms once it sees the money.' }, 429);
        const transfers = await import('@/lib/embedded/transfers');
        const connection = await transfers.getTransfers(db, business.projectId);
        const transfer = connection?.metadata.transfers.find((item) => item.reference === reference);
        if (!connection || !transfer) return reply({ error: 'No payment with that reference.' }, 404);
        const claimed = await transfers.claimTransfer(db, connection, transfer);
        return reply({ reference, status: claimed.status, note: 'The business checks its account and confirms it.' });
    }
    return reply({ error: 'Not found.' }, 404);
}
