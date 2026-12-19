import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { checkInvoicePayment, invoiceByPaymentReference } from '@/lib/invoice-generation';

/*
 * Where Paystack and Flutterwave send a customer after paying an invoice.
 * We check the payment with the provider (never trusting the query string)
 * and show a plain receipt line. The maintenance sweep catches payments made
 * without coming back here.
 */
export async function GET(req: NextRequest) {
    const ref = req.nextUrl.searchParams.get('ref') ?? '';
    let paid = false;
    if (/^cinv_[a-f0-9]{32}$/.test(ref)) {
        const db = createAdminClient();
        const invoiceId = await invoiceByPaymentReference(db, ref);
        if (invoiceId) paid = (await checkInvoicePayment(db, invoiceId)) === 'paid';
    }
    const message = paid ? 'Payment received. Thank you.' : "We couldn't confirm the payment yet. If you paid, it will show within the hour.";
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${paid ? 'Paid' : 'Payment'}</title></head><body style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#fff;color:#111"><p>${message}</p></body></html>`;
    return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
