import { PLATFORM_PRICES_START, PLATFORM_PRICES_USD } from '@/lib/billing/platform-prices';
import { escapeHtml } from '@/lib/email/sendbyte';

/**
 * The notice that platform usage is priced from PLATFORM_PRICES_START, sent
 * once to existing organizations' owners, admins and billing emails
 * (scripts/send-platform-pricing-notice.ts). A service notice about the
 * account, so it carries no unsubscribe link.
 */

const START_LABEL = new Date(PLATFORM_PRICES_START).toLocaleDateString('en-US', {
    month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
});

export const PLATFORM_PRICING_NOTICE_SUBJECT = `Platform usage pricing starts ${START_LABEL}`;

const money = (usd: number) => `$${Number(usd.toFixed(6))}`;

export const PLATFORM_PRICING_ROWS: Array<[string, string]> = [
    ['Agent run (scheduled and subagent runs too)', `${money(PLATFORM_PRICES_USD['runtime.runs'])} per run`],
    ['Session turn (Sessions API)', `${money(PLATFORM_PRICES_USD['runtime.sessions'])} per turn`],
    ['Tool call to your own MCP server', `${money(PLATFORM_PRICES_USD['apps.tool_calls'])} per call`],
    ['Tool call to an outside app (Composio, managed connectors)', '$0.005 per call (unchanged)'],
    ['Memory search', `${money(PLATFORM_PRICES_USD['memory.searches'])} per search`],
    ['Knowledge base or RAG query', `${money(PLATFORM_PRICES_USD['memory.rag'])} per query`],
    ['Memory saved', `${money(PLATFORM_PRICES_USD['memory.writes'])} per memory`],
    ['Document page read', `${money(PLATFORM_PRICES_USD['vision.documents'])} per page`],
    ['WhatsApp message, sent or received', `${money(PLATFORM_PRICES_USD['channels.whatsapp'])} per message`],
    ['Trace spans over your plan\'s monthly allowance (Pro)', `${money(PLATFORM_PRICES_USD['observability.traces'] * 100_000)} per 100,000 spans`],
];

export function firstName(name: string | null | undefined): string | null {
    const first = (name ?? '').trim().split(/\s+/)[0];
    if (!first || first.includes('@') || first.length > 40) return null;
    return first;
}

export function platformPricingNoticeEmail(input: { firstName: string | null; orgSlug?: string | null }): { subject: string; html: string; text: string } {
    const billingUrl = input.orgSlug
        ? `https://console.cencori.com/${encodeURIComponent(input.orgSlug)}/~/billing`
        : 'https://console.cencori.com';
    const greeting = input.firstName ? `Hi ${input.firstName},` : 'Hi there,';
    const p = (html: string) => `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#333;">${html}</p>`;
    const h = (text: string) => `<p style="margin:24px 0 8px;font-size:14px;font-weight:600;color:#111;">${text}</p>`;
    const rows = PLATFORM_PRICING_ROWS.map(([what, price]) =>
        `<tr><td style="padding:8px 12px 8px 0;border-bottom:1px solid #eee;font-size:13px;color:#333;">${escapeHtml(what)}</td>` +
        `<td style="padding:8px 0;border-bottom:1px solid #eee;font-size:13px;color:#111;white-space:nowrap;text-align:right;">${escapeHtml(price)}</td></tr>`).join('');

    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:0;color:#111;background:#fff;">
<div style="display:none;max-height:0;overflow:hidden;">From ${START_LABEL}, agent runs, sessions, memory and the rest of the platform are charged per use.</div>
<div style="max-width:560px;margin:0 auto;padding:32px 24px;">
  ${p(escapeHtml(greeting))}
  ${p(`Cencori has grown past the AI gateway. Agents, sessions, memory, tools, web, documents, WhatsApp and traces all run on it now. Until now, everything except models, web and outside app calls has been free. From <strong>${START_LABEL}</strong>, platform usage is charged per use.`)}
  ${h('What changes')}
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:0 0 16px;">${rows}</table>
  ${p('Agent tests and built-in tools stay free. Failed work is never charged. Model and web prices don\'t change.')}
  ${h('How it\'s paid')}
  ${p('On Pro, the $5 of usage included each month covers these charges first. After that they come from your credits or, if you\'ve turned on billing afterwards, go on your next usage bill. Enterprise is billed under its contract.')}
  ${p('On Pro, trace spans over the 250,000 a month are now stored and charged instead of being refused.')}
  ${h('See what it would cost you')}
  ${p(`Your usage breakdown already lists this usage at $0, so you can see what it would have cost before prices start.`)}
  <div style="text-align:center;margin:28px 0;">
    <a href="${billingUrl}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:6px;">Open billing</a>
  </div>
  ${p('Full prices: <a href="https://cencori.com/pricing" style="color:#111;">cencori.com/pricing</a>. Questions? Reply to this email.')}
  ${p('— The Cencori team')}
  <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#999;">You're receiving this because you manage an organization on Cencori. It's a notice about your account's pricing.</p>
</div>
</body></html>`;

    const text = [
        greeting,
        '',
        `Cencori has grown past the AI gateway. Agents, sessions, memory, tools, web, documents, WhatsApp and traces all run on it now. Until now, everything except models, web and outside app calls has been free. From ${START_LABEL}, platform usage is charged per use.`,
        '',
        'What changes',
        ...PLATFORM_PRICING_ROWS.map(([what, price]) => `- ${what}: ${price}`),
        '',
        'Agent tests and built-in tools stay free. Failed work is never charged. Model and web prices don\'t change.',
        '',
        'On Pro, the $5 of usage included each month covers these charges first. After that they come from your credits or, if you\'ve turned on billing afterwards, go on your next usage bill. Enterprise is billed under its contract.',
        '',
        `See what it would cost you: ${billingUrl}`,
        'Full prices: https://cencori.com/pricing',
        '',
        '— The Cencori team',
    ].join('\n');

    return { subject: PLATFORM_PRICING_NOTICE_SUBJECT, html, text };
}
