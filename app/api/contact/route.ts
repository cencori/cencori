import { SendByte } from '@sendbyte/node';
import { NextRequest, NextResponse } from 'next/server';
import { escapeHtml } from '@/lib/email/sendbyte';
import { createAdminClient } from '@/lib/supabaseAdmin';

const SENDBYTE_API_KEY = process.env.SENDBYTE_API_KEY || process.env.RESEND_API_KEY;
const CONTACT_FROM_EMAIL = process.env.RESEND_CONTACT_FROM_EMAIL || process.env.RESEND_FROM_EMAIL || '';

/**
 * Every inquiry goes to sales@. hello@ and support@ were never mailboxes: Sendbyte suppressed them
 * after hard bounces (hello@ on 2026-08-12), and from then on every submission failed.
 */
const CONTACT_INBOX = 'sales@cencori.com';

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/**
 * The contact form. The submission is saved first (contact_submissions), then emailed, so an
 * inquiry is kept even when email fails; the visitor sees success if either worked.
 */
export async function POST(request: NextRequest) {
    let body: Record<string, unknown>;
    try {
        body = await request.json();
    } catch {
        return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    }

    const name = text(body.name, 200);
    const email = text(body.email, 320);
    const company = text(body.company, 200);
    const type = text(body.type, 40) || 'general';
    const subject = text(body.subject, 300);
    const message = text(body.message, 10_000);

    if (!name || !email || !subject || !message) {
        return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
    }

    const admin = createAdminClient();
    let submissionId: string | null = null;
    try {
        const { data, error } = await admin
            .from('contact_submissions')
            .insert({ type, name, email, company: company || null, subject, message, sent_to: CONTACT_INBOX })
            .select('id')
            .single();
        if (error) throw error;
        submissionId = data.id;
    } catch (error) {
        console.error('[contact] could not save submission:', error instanceof Error ? error.message : error);
    }

    let emailError: string | null = null;
    let emailId: string | undefined;
    if (!SENDBYTE_API_KEY || !CONTACT_FROM_EMAIL) {
        emailError = 'Email not configured';
    } else {
        try {
            const result = await new SendByte(SENDBYTE_API_KEY).emails.send({
                from: CONTACT_FROM_EMAIL,
                to: [CONTACT_INBOX],
                reply_to: email,
                subject: `[Contact Form] ${subject}`,
                html: `
        <h2>New Contact Form Submission</h2>
        <p><strong>Type:</strong> ${escapeHtml(type.charAt(0).toUpperCase() + type.slice(1))}</p>
        <p><strong>Name:</strong> ${escapeHtml(name)}</p>
        <p><strong>Email:</strong> ${escapeHtml(email)}</p>
        <p><strong>Company:</strong> ${escapeHtml(company || 'Not provided')}</p>
        <p><strong>Subject:</strong> ${escapeHtml(subject)}</p>
        <hr />
        <p><strong>Message:</strong></p>
        <p>${escapeHtml(message).replace(/\n/g, '<br />')}</p>
      `,
            });
            emailId = result.id;
        } catch (error) {
            emailError = error instanceof Error ? error.message : String(error);
            console.error('[contact] Sendbyte error:', emailError);
        }
    }

    if (submissionId) {
        const { error } = await admin
            .from('contact_submissions')
            .update(emailError ? { email_error: emailError.slice(0, 1000) } : { emailed_at: new Date().toISOString() })
            .eq('id', submissionId);
        if (error) console.error('[contact] could not record email result:', error.message);
    }

    if (!submissionId && emailError) {
        return NextResponse.json({ error: 'Failed to send your message. Email sales@cencori.com instead.' }, { status: 500 });
    }
    return NextResponse.json({ success: true, id: submissionId ?? emailId });
}
