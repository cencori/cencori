import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { balanceOf, readDueByToken } from '@/lib/studio/dues';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Document', robots: { index: false, follow: false } };

/**
 * A business's quote, invoice or receipt as it stands, at the link Tensor shares
 * (lib/studio/dues.ts): what it is for, what is paid, what is left, and how to pay by transfer
 * into the business's own account. Printable; no sign-in, the link is the key.
 */
export default async function DuePage({ params }: { params: Promise<{ token: string }> }) {
    const { token } = await params;
    const db = createAdminClient();
    const due = await readDueByToken(db, token);
    if (!due) notFound();
    const [{ data: project }, { getTransfers, accountsOf }] = await Promise.all([
        db.from('projects').select('name, organizations(name)').eq('id', due.project_id).maybeSingle(),
        import('@/lib/embedded/transfers'),
    ]);
    const org = (project?.organizations ?? null) as unknown as { name: string } | { name: string }[] | null;
    const business = (Array.isArray(org) ? org[0]?.name : org?.name) ?? (project?.name as string | undefined) ?? '';
    const account = due.status === 'open' || due.status === 'quote' ? accountsOf((await getTransfers(db, due.project_id))?.metadata ?? null)[0] ?? null : null;
    const money = (value: number) => {
        try {
            return new Intl.NumberFormat('en-NG', { style: 'currency', currency: due.currency, maximumFractionDigits: 2 }).format(value);
        } catch {
            return `${due.currency} ${value.toLocaleString('en-NG')}`;
        }
    };
    const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const kind = due.status === 'paid' ? 'Receipt' : due.kind === 'quote' ? 'Quote' : 'Invoice';
    const left = balanceOf(due);

    return (
        <main className="mx-auto min-h-screen max-w-2xl bg-white px-6 py-12 text-neutral-900">
            <header className="mb-10 flex items-start justify-between gap-6">
                <div>
                    <p className="text-sm text-neutral-500">{business}</p>
                    <h1 className="mt-1 text-2xl font-semibold">{kind}</h1>
                </div>
                <div className="text-right text-sm text-neutral-500">
                    <p className="font-medium text-neutral-900">{due.number}</p>
                    <p>{day(due.created_at)}</p>
                    {due.status === 'cancelled' && <p className="mt-1 font-medium text-red-600">Cancelled</p>}
                    {due.status === 'declined' && <p className="mt-1 font-medium text-neutral-600">Declined</p>}
                </div>
            </header>

            <section className="mb-8 text-sm">
                <p className="text-neutral-500">For</p>
                <p className="font-medium">{due.person_name}</p>
                <p className="mt-3 text-neutral-500">Regarding</p>
                <p>{due.title}</p>
                {due.due_on && due.status === 'open' && (
                    <>
                        <p className="mt-3 text-neutral-500">Due</p>
                        <p>{day(due.due_on)}</p>
                    </>
                )}
            </section>

            <table className="mb-6 w-full text-sm">
                <thead>
                    <tr className="border-b border-neutral-200 text-left text-neutral-500">
                        <th className="py-2 font-normal">Item</th>
                        <th className="py-2 text-right font-normal">Qty</th>
                        <th className="py-2 text-right font-normal">Price</th>
                        <th className="py-2 text-right font-normal">Amount</th>
                    </tr>
                </thead>
                <tbody>
                    {(due.items.length ? due.items : [{ name: due.title, quantity: 1, unit_price: due.total }]).map((item, index) => (
                        <tr key={index} className="border-b border-neutral-100">
                            <td className="py-2">{item.name}</td>
                            <td className="py-2 text-right">{item.quantity}</td>
                            <td className="py-2 text-right">{money(item.unit_price)}</td>
                            <td className="py-2 text-right">{money(item.quantity * item.unit_price)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>

            <dl className="mb-10 ml-auto w-full max-w-xs space-y-1 text-sm">
                <div className="flex justify-between font-medium"><dt>Total</dt><dd>{money(due.total)}</dd></div>
                {due.paid > 0 && <div className="flex justify-between text-neutral-600"><dt>Paid</dt><dd>{money(due.paid)}</dd></div>}
                {due.kind === 'invoice' && due.status !== 'cancelled' && (
                    <div className="flex justify-between border-t border-neutral-200 pt-1 font-semibold"><dt>{left > 0 ? 'Balance' : 'Paid in full'}</dt><dd>{money(left)}</dd></div>
                )}
            </dl>

            {due.payments.length > 0 && (
                <section className="mb-10 text-sm">
                    <p className="mb-2 text-neutral-500">Payments</p>
                    {due.payments.map((payment, index) => (
                        <p key={index} className="flex justify-between border-b border-neutral-100 py-1">
                            <span>{day(payment.at)}{payment.via === 'cash' ? ' · cash' : payment.via === 'transfer' ? ' · transfer' : ''}</span>
                            <span>{money(payment.amount)}</span>
                        </p>
                    ))}
                </section>
            )}

            {account && (
                <section className="rounded-lg border border-neutral-200 p-4 text-sm">
                    <p className="mb-2 font-medium">Pay by bank transfer</p>
                    <p>{account.account_name}</p>
                    <p>{account.bank} · {account.account_number}</p>
                    <p className="mt-2 text-neutral-500">Put <span className="font-medium text-neutral-900">{due.number}</span> in the narration.</p>
                </section>
            )}
        </main>
    );
}
