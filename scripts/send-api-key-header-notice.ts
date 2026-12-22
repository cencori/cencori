/**
 * Sends the API key header notice (lib/email/api-key-header-notice.ts). A dry run unless --send
 * is given.
 *
 * The list is a JSON file of { email, name? }: every account with a confirmed email, taken from
 * the database by whoever runs this. Every address written to is appended to <list>.sent and
 * skipped next time, so a run that stops half-way can be run again.
 *
 * Usage:
 *   npx tsx scripts/send-api-key-header-notice.ts --to you@example.com --send   (one test)
 *   npx tsx scripts/send-api-key-header-notice.ts recipients.json               (dry run)
 *   npx tsx scripts/send-api-key-header-notice.ts recipients.json --send
 */

import fs from 'node:fs';
import path from 'node:path';

for (const filename of ['.env', '.env.local']) {
    const envPath = path.resolve(process.cwd(), filename);
    if (!fs.existsSync(envPath)) continue;
    fs.readFileSync(envPath, 'utf8').split('\n').forEach((line) => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;
        const eq = trimmed.indexOf('=');
        if (eq === -1) return;
        const key = trimmed.slice(0, eq).trim();
        const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
        if (!(key in process.env)) process.env[key] = value;
    });
}

const FROM = 'Bola Banjo of Cencori <system@send.cencori.com>';
const TOGETHER = 10;
const PAUSE_MS = 200;

interface Recipient { email: string; name?: string | null }

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(name);
    return i === -1 ? undefined : process.argv[i + 1];
}

async function main() {
    const send = process.argv.includes('--send');
    const testTo = arg('--to');
    const listPath = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : undefined;
    if (!testTo && !listPath) throw new Error('Give the recipients JSON file, or --to <email> for a test.');

    const apiKey = process.env.SENDBYTE_API_KEY || process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error('SENDBYTE_API_KEY or RESEND_API_KEY must be set');
    const replyTo = process.env.RESEND_REPLY_TO_EMAIL?.split(',')[0]?.trim() || undefined;

    const { apiKeyHeaderNoticeEmail, API_KEY_HEADER_NOTICE_SUBJECT } = await import('../lib/email/api-key-header-notice');
    const { firstName } = await import('../lib/email/platform-pricing-notice');

    const sentPath = listPath ? `${listPath}.sent` : undefined;
    const already = new Set(sentPath && fs.existsSync(sentPath) ? fs.readFileSync(sentPath, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : []);
    const listed: Recipient[] = testTo ? [{ email: testTo }] : JSON.parse(fs.readFileSync(listPath as string, 'utf8'));
    const seen = new Set<string>();
    const recipients: Recipient[] = [];
    for (const entry of listed) {
        const email = entry.email?.trim().toLowerCase();
        if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || /@phone\.invalid$/.test(email) || seen.has(email)) continue;
        seen.add(email);
        if (!already.has(email)) recipients.push({ ...entry, email });
    }

    console.log(`=== ${API_KEY_HEADER_NOTICE_SUBJECT} ===`);
    console.log(`Listed: ${listed.length}   unique: ${seen.size}   to send: ${recipients.length}`);
    console.log(`From: ${FROM}${replyTo ? `   reply-to: ${replyTo}` : ''}`);
    if (!send) { console.log('Dry run. No emails sent.'); return; }

    const { SendByte } = await import('@sendbyte/node');
    const sendbyte = new SendByte(apiKey);
    let sent = 0;
    const failures: string[] = [];
    for (let start = 0; start < recipients.length; start += TOGETHER) {
        await Promise.all(recipients.slice(start, start + TOGETHER).map(async (r) => {
            const email = apiKeyHeaderNoticeEmail({ firstName: firstName(r.name) });
            try {
                await sendbyte.emails.send({
                    from: FROM,
                    to: r.email,
                    reply_to: replyTo,
                    subject: email.subject,
                    html: email.html,
                    text: email.text,
                });
                if (sentPath) fs.appendFileSync(sentPath, `${r.email}\n`);
                sent += 1;
            } catch (error) {
                failures.push(`${r.email}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }));
        await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
    }
    console.log(`Sent: ${sent}   Failed: ${failures.length}`);
    for (const f of failures) console.log(`  ${f}`);
}

main().catch((error) => {
    console.error('Send failed:', error instanceof Error ? error.message : error);
    process.exit(1);
});
