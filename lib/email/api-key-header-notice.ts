import { launchTemplate } from '@/lib/email-templates';
import { escapeHtml } from '@/lib/email/sendbyte';

/**
 * The notice that calls sending the key in the `CENCORI_API_KEY` header fail, and how to fix them
 * (scripts/send-api-key-header-notice.ts). A service notice, so it goes to every account and
 * carries no unsubscribe link.
 */

export const API_KEY_HEADER_NOTICE_SUBJECT = 'Your Cencori API calls may be failing: here is the fix';

const UPGRADES: Array<[string, string]> = [
    ['JavaScript', 'npm install cencori@1.23.1'],
    ['Python', 'pip install --upgrade cencori'],
    ['Go', 'go get github.com/cencori/cencori-go@v1.6.2'],
    ['Rust', 'cargo add cencori@1.5.1'],
];

export function apiKeyHeaderNoticeEmail(input: { firstName: string | null }): { subject: string; html: string; text: string } {
    const greeting = input.firstName ? `Hi ${input.firstName},` : 'Hi there,';
    const code = (text: string) => `<code style="font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;color:#111;">${escapeHtml(text)}</code>`;
    const strong = (text: string) => `<strong style="color:#111;">${text}</strong>`;

    const table = (headings: string[], rows: string[][]) => ({
        html: `<table cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:0 0 24px;border:1px solid #e5e5e5;">` +
            `<tr>${headings.map((text) => `<th align="left" style="padding:10px 12px;background:#f7f7f7;border-bottom:1px solid #e5e5e5;font-size:12px;font-weight:600;color:#111;">${text}</th>`).join('')}</tr>` +
            rows.map((cells) => `<tr>${cells.map((cell) => `<td style="padding:10px 12px;border-bottom:1px solid #eee;font-size:13px;line-height:1.5;color:#555;word-break:break-word;">${cell}</td>`).join('')}</tr>`).join('') +
            '</table>',
    });

    const html = launchTemplate({
        preheader: 'Calls that send the CENCORI_API_KEY header now fail. Upgrade your SDK or rename the header.',
        greeting: escapeHtml(greeting),
        paragraphs: [
            `If your app sends its key in the ${code('CENCORI_API_KEY')} header, its calls to Cencori are now failing with a 401 "Missing API key" error. Our hosting provider began blocking that header on December 22. Older Cencori SDKs use it, so you may be affected without having set it yourself.`,
            `${strong('If you use a Cencori SDK')}, upgrade it and redeploy:`,
            table(['SDK', 'Upgrade with'], [
                ...UPGRADES.map(([language, command]) => [`<span style="white-space:nowrap;">${language}</span>`, code(command)]),
                ['PHP', "Reply to this email and we'll help you directly"],
            ]),
            `${strong('If you call the API directly')}, rename the header. The key itself stays the same:`,
            table(['Old header', 'New header'], [[code('CENCORI_API_KEY'), code('Cencori-Api-Key')]]),
            `Your key hasn't changed, and neither has the ${code('CENCORI_API_KEY')} environment variable. If you use ${code('Authorization: Bearer')}, or you don't call the API, you don't need to do anything.`,
            'Sorry for the disruption. Reply to this email if anything still fails.',
        ],
        ctaText: 'Read the docs',
        ctaUrl: 'https://cencori.com/docs/installation',
        signOff: 'Bola Banjo of Cencori',
        footerContext: 'You received this because you have a Cencori account. It\'s a notice about the service.',
    });

    const text = [
        greeting,
        '',
        'If your app sends its key in the CENCORI_API_KEY header, its calls to Cencori are now failing with a 401 "Missing API key" error. Our hosting provider began blocking that header on December 22. Older Cencori SDKs use it, so you may be affected without having set it yourself.',
        '',
        'If you use a Cencori SDK, upgrade it and redeploy:',
        ...UPGRADES.map(([language, command]) => `- ${language}: ${command}`),
        '- PHP: reply to this email and we\'ll help you directly',
        '',
        'If you call the API directly, rename the header to Cencori-Api-Key.',
        '',
        'Your key hasn\'t changed, and neither has the CENCORI_API_KEY environment variable. If you use Authorization: Bearer, or you don\'t call the API, you don\'t need to do anything.',
        '',
        'Sorry for the disruption. Reply to this email if anything still fails.',
        '',
        'Bola Banjo of Cencori',
    ].join('\n');

    return { subject: API_KEY_HEADER_NOTICE_SUBJECT, html, text };
}
