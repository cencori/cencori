/**
 * The browser tool: an agent opens pages, reads them, clicks, types and
 * submits, in a real Chromium on Browserbase (./browserbase).
 *
 * - One browser per conversation (a run or a session), kept open between
 *   tool calls: each call connects, acts and lets go. Released when the run
 *   ends or it sits idle (sweepIdleBrowsers), charged by the minute (web.browse).
 * - One Browserbase context per end user, so a site they're signed in to stays
 *   signed in next time.
 * - Secrets: the model types `{{vault.<name>}}`; the real value goes into the
 *   page only when the page's host is one the secret allows (lib/vault). Every
 *   value the conversation could use is masked in what the model reads back.
 * - The owner can turn on confirm_submits: browser_submit then waits for
 *   approval in a run, and needs the person's yes in a conversation; clicking
 *   a submit-looking button with browser_click is refused.
 */
import puppeteer, { type Browser, type ElementHandle, type KeyInput, type Page } from 'puppeteer';
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { chargePlatformUsage } from '@/lib/billing/platform-pricing';
import { browserMinutes } from '@/lib/web/browse-billing';
import { readVaultFile, usableFiles } from '@/lib/vault/files';
import { hostAllowed, normalizeHosts, placeholderNames, PLACEHOLDER_RE, redactSecrets, revealSecret, secretValuesForMasking, usableSecrets, VaultError } from '@/lib/vault/vault';
import { BrowserbaseError, browserbaseConfigured, createContext, createSession, getSession, releaseSession } from './browserbase';
import { SYSTEM_TOOL_DEFAULT_DESCRIPTIONS } from '@/lib/embedded/system-tool-defaults';

type Db = ReturnType<typeof createAdminClient>;

/** The browser as a version stores it under system_tools.browser. */
export interface BrowserToolConfig {
    description?: string;
    /** Submitting (applications, orders, messages) waits for a person's yes. */
    confirm_submits?: boolean;
    /** When set, the only sites the agent may open (a host or its subdomains). */
    allowed_sites?: string[];
}

export const BROWSER_OPEN = 'browser_open';
export const BROWSER_READ = 'browser_read';
export const BROWSER_CLICK = 'browser_click';
export const BROWSER_TYPE = 'browser_type';
export const BROWSER_SELECT = 'browser_select';
export const BROWSER_PRESS = 'browser_press';
export const BROWSER_SCROLL = 'browser_scroll';
export const BROWSER_BACK = 'browser_back';
export const BROWSER_SUBMIT = 'browser_submit';
export const BROWSER_UPLOAD = 'browser_upload';
export const LIST_SAVED_LOGINS = 'list_saved_logins';

export const BROWSER_TOOL_NAMES = [BROWSER_OPEN, BROWSER_READ, BROWSER_CLICK, BROWSER_TYPE, BROWSER_SELECT, BROWSER_PRESS, BROWSER_SCROLL, BROWSER_BACK, BROWSER_SUBMIT, BROWSER_UPLOAD, LIST_SAVED_LOGINS] as const;

/** Tool rounds a reply may take when the browser is on: a job application is dozens of steps. */
export const BROWSER_TOOL_MAX_ITERATIONS = 60;

const KEEP_ALIVE_SECONDS = 60 * 60;
const IDLE_RELEASE_MS = 5 * 60_000;
/** Under Browserbase's own limit (KEEP_ALIVE_SECONDS), which ends it anyway. */
const RUN_IDLE_RELEASE_MS = 55 * 60_000;
const ACTION_TIMEOUT_MS = 20_000;
const SETTLE_MS = 4_000;
const MAX_ELEMENTS = 150;
const MAX_PAGE_TEXT = 6_000;
const DESCRIPTION_MAX = 1_000;

const SUBMIT_WORDS = /\b(submit|apply|send|pay|place order|checkout|check out|confirm|book|purchase|buy|sign up|register|finish|complete)\b/i;
const ALLOWED_KEYS = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', 'Space']);

export function readBrowserConfig(value: unknown): BrowserToolConfig | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = value as Record<string, unknown>;
    const out: BrowserToolConfig = {};
    if (typeof raw.description === 'string' && raw.description.trim()) out.description = raw.description.trim().slice(0, DESCRIPTION_MAX);
    if (raw.confirm_submits === true) out.confirm_submits = true;
    if (Array.isArray(raw.allowed_sites) && raw.allowed_sites.length > 0) {
        try { out.allowed_sites = normalizeHosts(raw.allowed_sites); } catch { /* bad list: ignored, as unset */ }
    }
    return out;
}

/** For saving a version: a clean config, or a message saying what's wrong. */
export function buildBrowserConfig(value: unknown): { ok: true; config: BrowserToolConfig } | { ok: false; message: string } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'browser must be an object.' };
    const raw = value as Record<string, unknown>;
    if (raw.allowed_sites !== undefined && raw.allowed_sites !== null && !(Array.isArray(raw.allowed_sites) && raw.allowed_sites.length === 0)) {
        try { normalizeHosts(raw.allowed_sites); } catch (error) { return { ok: false, message: `browser.allowed_sites: ${(error as Error).message}` }; }
    }
    return { ok: true, config: readBrowserConfig(value) ?? {} };
}

type FunctionToolDefinition = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): FunctionToolDefinition => ({
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
});

const REF = { type: 'integer', description: 'The element\'s number from the last page you read, e.g. 12.' };

export function browserDefinitions(config: BrowserToolConfig): FunctionToolDefinition[] {
    const sites = config.allowed_sites?.length ? ` You can only open ${config.allowed_sites.join(', ')} (and their subdomains).` : '';
    const intro = `${config.description || SYSTEM_TOOL_DEFAULT_DESCRIPTIONS.browser}\n\n`
        + 'Every browser tool returns the page as it is afterwards: its URL, its elements numbered [n] (links, buttons, fields, with their current values), and its text. Use those numbers as ref.';
    const confirm = config.confirm_submits
        ? ' This agent must have a person\'s yes before submitting: in a live chat, say exactly what you\'ll submit and wait for them to agree, then call this with person_confirmed: true; in a background run it waits for approval.'
        : '';
    return [
        fn(BROWSER_OPEN, `Open a web page in your browser.${sites} ${intro}`, { url: { type: 'string', description: 'The full URL, e.g. https://www.linkedin.com/jobs/.' } }, ['url']),
        fn(BROWSER_READ, 'Read the current page again (after it changed on its own, or to see it in full).'),
        fn(BROWSER_CLICK, 'Click a link, button, checkbox or tab. Not for the final click that sends a form (an application, order, payment, booking or message): use browser_submit for that.', { ref: REF }, ['ref']),
        fn(BROWSER_TYPE,
            'Type into a field, replacing what\'s in it. For a password, an email or anything else saved for you, type its placeholder, e.g. {{vault.linkedin_password}}: the real value is filled in on the page and you never see it. list_saved_logins says what\'s saved.',
            {
                ref: REF,
                text: { type: 'string', description: 'What to type. Placeholders like {{vault.name}} are filled in from saved logins.' },
                press_enter: { type: 'boolean', description: 'Press Enter afterwards (to search, or sign in from a password field).' },
            },
            ['ref', 'text']),
        fn(BROWSER_SELECT, 'Choose an option in a dropdown (select).', { ref: REF, option: { type: 'string', description: 'The option\'s text as the page shows it.' } }, ['ref', 'option']),
        fn(BROWSER_PRESS, `Press a key on the page: ${[...ALLOWED_KEYS].join(', ')}.`, { key: { type: 'string' } }, ['key']),
        fn(BROWSER_SCROLL, 'Scroll the page, to load more of it.', { direction: { type: 'string', enum: ['down', 'up'] } }, ['direction']),
        fn(BROWSER_BACK, 'Go back to the previous page.'),
        fn(BROWSER_SUBMIT,
            `The final click that sends something on someone's behalf: an application, an order, a payment, a booking, a message.${confirm}`,
            {
                ref: REF,
                summary: { type: 'string', description: 'What this submits, in one line, e.g. "Application for Product Designer at Acme, with CV and cover letter".' },
                ...(config.confirm_submits ? { person_confirmed: { type: 'boolean', description: 'True only when the person said yes to exactly this, in this conversation.' } } : {}),
            },
            ['ref', 'summary']),
        fn(BROWSER_UPLOAD,
            'Attach one of the person\'s saved files (a CV, a cover letter) to a file field. Give the field\'s ref, or the ref of its "Upload" / "Attach resume" button. list_saved_logins lists the saved files; you never see their contents.',
            {
                ref: REF,
                file: { type: 'string', description: 'The saved file\'s name, e.g. cv.' },
            },
            ['ref', 'file']),
        fn(LIST_SAVED_LOGINS, 'The logins, other secrets and files saved for this person: names, the sites each works on and filenames, never the values or contents. Type a login with its placeholder, e.g. {{vault.linkedin_password}}; attach a file with browser_upload.'),
    ];
}

/** In a background run, browser_submit waits for approval when the owner asked for that. */
export function browserNeedsApproval(name: string, config: BrowserToolConfig | null): boolean {
    return Boolean(config?.confirm_submits) && name === BROWSER_SUBMIT;
}

export interface BrowserCallContext {
    organizationId: string;
    projectId: string;
    agentId: string;
    surface: 'preview' | 'conversation' | 'run';
    conversationId?: string | null;
    endUserId?: string | null;
    environment?: string | null;
    /** Set when the call runs after a person approved it (a paused run). */
    approved?: boolean;
}

export interface BrowserOutcome {
    ok: boolean;
    output: string;
}

class BrowserToolError extends Error {}

function fail(message: string): BrowserOutcome {
    return { ok: false, output: message };
}

function parseArgs(argsJson: string): Record<string, unknown> {
    try {
        const parsed = JSON.parse(argsJson || '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
    } catch {
        throw new BrowserToolError('The arguments weren\'t valid JSON.');
    }
}

function refArg(args: Record<string, unknown>): number {
    const ref = Number(args.ref);
    if (!Number.isInteger(ref) || ref < 1) throw new BrowserToolError('ref must be an element number from the last page you read.');
    return ref;
}

/** A URL the agent may open: http(s), a public host, and one the owner allows. */
export function checkOpenUrl(raw: unknown, config: BrowserToolConfig): URL {
    if (typeof raw !== 'string' || !raw.trim()) throw new BrowserToolError('Give the full URL to open.');
    let url: URL;
    try {
        url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    } catch {
        throw new BrowserToolError(`"${raw}" isn't a web address.`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new BrowserToolError('Only http and https pages can be opened.');
    const host = url.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local') || /^[\d.]+$/.test(host) || host.includes(':')) {
        throw new BrowserToolError('That address isn\'t a public website.');
    }
    if (config.allowed_sites?.length && !hostAllowed(host, config.allowed_sites)) {
        throw new BrowserToolError(`This agent can only open ${config.allowed_sites.join(', ')}.`);
    }
    return url;
}

interface SnapshotElement {
    ref: number;
    role: string;
    label: string;
    type?: string;
    value?: string;
    checked?: boolean;
    options?: string[];
    disabled?: boolean;
    required?: boolean;
    href?: string;
    submits?: boolean;
}

export interface Snapshot {
    url: string;
    title: string;
    elements: SnapshotElement[];
    text: string;
    truncated: boolean;
}

/**
 * Runs in the page: numbers the visible interactive elements (data-cencori-ref)
 * and describes them, with the page's text. Plain JavaScript only: it's sent
 * to the browser as source.
 */
export function pageSnapshot(maxElements: number, maxText: number): Snapshot {
    const visible = (el: Element) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    document.querySelectorAll('[data-cencori-ref]').forEach((el) => el.removeAttribute('data-cencori-ref'));
    const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=combobox],[role=switch],[contenteditable="true"]';
    const elements: SnapshotElement[] = [];
    let n = 0;
    for (const node of Array.from(document.querySelectorAll(selector))) {
        if (elements.length >= maxElements) break;
        const el = node as HTMLElement & { value?: string; checked?: boolean; disabled?: boolean; required?: boolean; form?: HTMLFormElement | null };
        if (!visible(el)) continue;
        n += 1;
        el.setAttribute('data-cencori-ref', String(n));
        const tag = el.tagName.toLowerCase();
        const type = (el.getAttribute('type') || '').toLowerCase();
        const role = el.getAttribute('role')
            || (tag === 'a' ? 'link'
                : tag === 'button' || type === 'submit' || type === 'button' || type === 'reset' ? 'button'
                    : tag === 'select' ? 'select'
                        : tag === 'textarea' ? 'textbox'
                            : tag === 'input' ? (['checkbox', 'radio', 'file', 'range', 'color'].includes(type) ? type : 'textbox')
                                : tag);
        let label = el.getAttribute('aria-label') || '';
        if (!label && el.id) {
            const forLabel = document.querySelector(`label[for="${CSS.escape(el.id)}"]`) as HTMLElement | null;
            if (forLabel) label = forLabel.innerText;
        }
        if (!label) {
            const wrapping = el.closest('label') as HTMLElement | null;
            if (wrapping) label = wrapping.innerText;
        }
        if (!label) label = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '';
        if (!label && tag !== 'input' && tag !== 'select' && tag !== 'textarea') label = el.innerText || '';
        if (!label && (type === 'submit' || type === 'button')) label = el.value || (type === 'submit' ? 'Submit' : '');
        if (!label) label = el.getAttribute('name') || '';
        const item: SnapshotElement = { ref: n, role, label: label.replace(/\s+/g, ' ').trim().slice(0, 100) };
        if (tag === 'input' && type) item.type = type;
        if (tag === 'input' || tag === 'textarea') {
            if (type === 'password') item.value = el.value ? '••••••••' : '';
            else if (type === 'checkbox' || type === 'radio') item.checked = Boolean(el.checked);
            else if (type !== 'file') item.value = String(el.value || '').slice(0, 200);
        }
        if (tag === 'select') {
            const select = el as unknown as HTMLSelectElement;
            item.value = select.options[select.selectedIndex]?.text?.trim() || '';
            item.options = Array.from(select.options).slice(0, 25).map((o) => o.text.trim().slice(0, 60));
        }
        if (el.disabled) item.disabled = true;
        if (el.required) item.required = true;
        if (tag === 'a') item.href = (el.getAttribute('href') || '').slice(0, 120);
        if (type === 'submit' || (tag === 'button' && (!type || type === 'submit') && el.form)) item.submits = true;
        elements.push(item);
    }
    // File fields are usually hidden behind a styled "Upload" button: list them anyway, for browser_upload.
    for (const node of Array.from(document.querySelectorAll('input[type=file]'))) {
        if (elements.length >= maxElements) break;
        const input = node as HTMLInputElement;
        if (input.hasAttribute('data-cencori-ref') || input.disabled) continue;
        n += 1;
        input.setAttribute('data-cencori-ref', String(n));
        let label = input.getAttribute('aria-label') || '';
        if (!label && input.id) label = (document.querySelector(`label[for="${CSS.escape(input.id)}"]`) as HTMLElement | null)?.innerText || '';
        if (!label) label = (input.closest('label') as HTMLElement | null)?.innerText || '';
        if (!label) {
            let parent = input.parentElement;
            for (let i = 0; i < 3 && parent && !label; i += 1, parent = parent.parentElement) label = (parent.innerText || '').trim();
        }
        if (!label) label = input.getAttribute('name') || 'File';
        const item: SnapshotElement = { ref: n, role: 'file', label: label.replace(/\s+/g, ' ').trim().slice(0, 100) };
        if (input.required) item.required = true;
        elements.push(item);
    }
    const text = (document.body?.innerText || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return { url: location.href, title: document.title, elements, text: text.slice(0, maxText), truncated: text.length > maxText };
}

function describeElement(el: SnapshotElement): string {
    const parts = [`[${el.ref}] ${el.role}`];
    if (el.label) parts.push(JSON.stringify(el.label));
    if (el.type && el.role === 'textbox' && el.type !== 'text') parts.push(`(${el.type})`);
    if (el.value !== undefined && el.role !== 'link' && el.role !== 'button') parts.push(`value=${JSON.stringify(el.value)}`);
    if (el.checked !== undefined) parts.push(el.checked ? 'checked' : 'unchecked');
    if (el.options) parts.push(`options: ${el.options.map((o) => JSON.stringify(o)).join(', ')}`);
    if (el.href) parts.push(`→ ${el.href}`);
    if (el.required) parts.push('required');
    if (el.disabled) parts.push('disabled');
    if (el.submits) parts.push('(submits the form)');
    return parts.join(' ');
}

export function formatSnapshot(snapshot: Snapshot, note?: string): string {
    return [
        ...(note ? [note, ''] : []),
        `Page: ${snapshot.title || '(no title)'}`,
        `URL: ${snapshot.url}`,
        '',
        snapshot.elements.length ? 'Elements:' : 'No links, buttons or fields on this page.',
        ...snapshot.elements.map(describeElement),
        '',
        'Text:',
        snapshot.text || '(no text)',
        ...(snapshot.truncated ? ['… (the page goes on; scroll down to load or read more)'] : []),
    ].join('\n');
}

async function settle(page: Page): Promise<void> {
    await Promise.race([
        page.waitForNetworkIdle({ idleTime: 500, timeout: SETTLE_MS }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, SETTLE_MS)),
    ]);
}

async function activePage(browser: Browser): Promise<Page> {
    const pages = (await browser.pages()).filter((p) => !p.isClosed());
    // A link that opened a new tab: work in the newest real page.
    const real = pages.filter((p) => p.url() !== 'about:blank');
    const page = real[real.length - 1] ?? pages[0] ?? await browser.newPage();
    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(ACTION_TIMEOUT_MS);
    return page;
}

async function elementFor(page: Page, ref: number): Promise<ElementHandle<Element>> {
    const handle = await page.$(`[data-cencori-ref="${ref}"]`);
    if (!handle) throw new BrowserToolError(`There's no element [${ref}] on the page now. Read the page again (browser_read) and use the new numbers.`);
    return handle;
}

/**
 * Functions sent into the page are sent as their source. A bundler that keeps
 * function names (esbuild's keepNames, as tsx uses) wraps inner functions in
 * __name(), which the page doesn't have: define it there first. Per page load,
 * so call it before each evaluate of our own functions.
 */
export async function pageShim(page: Page): Promise<void> {
    await page.evaluate('globalThis.__name = globalThis.__name || ((f) => f)');
}

async function snapshotOf(page: Page): Promise<Snapshot> {
    await pageShim(page);
    return page.evaluate(pageSnapshot, MAX_ELEMENTS, MAX_PAGE_TEXT);
}

// ── The conversation's browser ──────────────────────────────────────────────

interface OpenBrowser {
    rowId: string;
    browserbaseSessionId: string;
    browser: Browser;
}

async function profileContextId(db: Db, projectId: string, externalUserId: string | null): Promise<string> {
    let query = db.from('agent_browser_profiles').select('id, browserbase_context_id').eq('project_id', projectId);
    query = externalUserId ? query.eq('external_user_id', externalUserId) : query.is('external_user_id', null);
    const { data } = await query.maybeSingle();
    const existing = data as { id: string; browserbase_context_id: string } | null;
    if (existing) {
        await db.from('agent_browser_profiles').update({ last_used_at: new Date().toISOString() }).eq('id', existing.id);
        return existing.browserbase_context_id;
    }
    const context = await createContext();
    const { error } = await db.from('agent_browser_profiles').insert({ project_id: projectId, external_user_id: externalUserId, browserbase_context_id: context.id, last_used_at: new Date().toISOString() });
    if (error) {
        // Made at the same moment by another call: use theirs.
        const { data: raced } = await (externalUserId
            ? db.from('agent_browser_profiles').select('browserbase_context_id').eq('project_id', projectId).eq('external_user_id', externalUserId)
            : db.from('agent_browser_profiles').select('browserbase_context_id').eq('project_id', projectId).is('external_user_id', null)).maybeSingle();
        const id = (raced as { browserbase_context_id?: string } | null)?.browserbase_context_id;
        if (id) return id;
        throw new Error(`Could not save the browser profile: ${error.message}`);
    }
    return context.id;
}

/** The conversation's browser, opening one when it has none (or the last one ended). */
async function connectBrowser(db: Db, ctx: BrowserCallContext, conversationId: string): Promise<OpenBrowser> {
    const { data } = await db.from('agent_browser_sessions')
        .select('id, browserbase_session_id, connect_url_encrypted')
        .eq('project_id', ctx.projectId).eq('conversation_id', conversationId).eq('status', 'open')
        .maybeSingle();
    const open = data as { id: string; browserbase_session_id: string; connect_url_encrypted: string } | null;
    if (open) {
        try {
            const browser = await puppeteer.connect({ browserWSEndpoint: decryptApiKey(open.connect_url_encrypted, ctx.organizationId), defaultViewport: null });
            await db.from('agent_browser_sessions').update({ last_used_at: new Date().toISOString() }).eq('id', open.id);
            return { rowId: open.id, browserbaseSessionId: open.browserbase_session_id, browser };
        } catch {
            // It ended (timed out, released elsewhere): settle it and open another.
            await finishBrowserSession(db, open.id);
        }
    }

    const externalUserId = ctx.endUserId?.trim() || null;
    const contextId = await profileContextId(db, ctx.projectId, externalUserId);
    const session = await createSession({
        contextId,
        timeoutSeconds: KEEP_ALIVE_SECONDS,
        metadata: { project: ctx.projectId, agent: ctx.agentId, conversation: conversationId.slice(0, 64) },
    });
    const { data: row, error } = await db.from('agent_browser_sessions').insert({
        organization_id: ctx.organizationId,
        project_id: ctx.projectId,
        agent_id: ctx.agentId,
        conversation_id: conversationId,
        surface: ctx.surface,
        external_user_id: externalUserId,
        browserbase_session_id: session.id,
        connect_url_encrypted: encryptApiKey(session.connectUrl, ctx.organizationId),
    }).select('id').single();
    if (error || !row) {
        // Another call opened one for this conversation at the same moment: let ours go, use theirs.
        await releaseSession(session.id).catch(() => undefined);
        const { data: theirs } = await db.from('agent_browser_sessions')
            .select('id, browserbase_session_id, connect_url_encrypted')
            .eq('project_id', ctx.projectId).eq('conversation_id', conversationId).eq('status', 'open').maybeSingle();
        const t = theirs as { id: string; browserbase_session_id: string; connect_url_encrypted: string } | null;
        if (!t) throw new Error(`Could not open a browser: ${error?.message ?? 'unknown error'}`);
        const browser = await puppeteer.connect({ browserWSEndpoint: decryptApiKey(t.connect_url_encrypted, ctx.organizationId), defaultViewport: null });
        return { rowId: t.id, browserbaseSessionId: t.browserbase_session_id, browser };
    }
    const browser = await puppeteer.connect({ browserWSEndpoint: session.connectUrl, defaultViewport: null });
    return { rowId: (row as { id: string }).id, browserbaseSessionId: session.id, browser };
}

/** Proxy data charged in whole MB (decimal), rounded up; nothing when none went through it. */
export function proxyChargeMb(bytes: number): number {
    return bytes > 0 ? Math.ceil(bytes / 1_000_000) : 0;
}

/**
 * Release a browser and charge its minutes and proxy data, once. Safe to call twice: only
 * the call that flips it from open to released charges.
 */
async function finishBrowserSession(db: Db, rowId: string): Promise<void> {
    const { data } = await db.from('agent_browser_sessions')
        .update({ status: 'released', released_at: new Date().toISOString() })
        .eq('id', rowId).eq('status', 'open')
        .select('id, organization_id, project_id, agent_id, browserbase_session_id, external_user_id, created_at, surface')
        .maybeSingle();
    const row = data as { id: string; organization_id: string; project_id: string; agent_id: string | null; browserbase_session_id: string; external_user_id: string | null; created_at: string; surface: string | null } | null;
    if (!row) return;
    let startedAt: string | null = row.created_at;
    let endedAt: string | null = new Date().toISOString();
    let proxyBytes = 0;
    try { await releaseSession(row.browserbase_session_id); } catch { /* already over: read it below */ }
    try {
        // Read after release: the final times and the proxy data it used.
        const s = await getSession(row.browserbase_session_id);
        startedAt = s.startedAt ?? startedAt;
        endedAt = s.endedAt ?? endedAt;
        proxyBytes = Math.max(0, Number(s.proxyBytes) || 0);
    } catch { /* our own times stand */ }
    const minutes = browserMinutes(startedAt, endedAt);
    const proxyMb = proxyChargeMb(proxyBytes);
    // The agent's name, so the usage breakdown splits browser time by agent.
    let agentName: string | undefined;
    if (row.agent_id) {
        const { data: agent } = await db.from('agents').select('name').eq('id', row.agent_id).maybeSingle();
        agentName = (agent as { name?: string } | null)?.name || undefined;
    }
    const charge = { organizationId: row.organization_id, endpoint: 'agents/browser', detail: agentName, projectId: row.project_id, endUserId: row.external_user_id };
    const charged = await chargePlatformUsage({ ...charge, meter: 'web.agent_browser', quantity: minutes, reference: `agent-browser:${row.id}` })
        + (proxyMb > 0 ? await chargePlatformUsage({ ...charge, meter: 'web.proxy_data', quantity: proxyMb, reference: `agent-browser-proxy:${row.id}` }) : 0);
    await db.from('agent_browser_sessions').update({ minutes, proxy_bytes: proxyBytes, charged_usd: Math.round(charged * 1_000_000) / 1_000_000 }).eq('id', row.id);
}

/** Let go of a conversation's browser (a run finished). */
export async function releaseConversationBrowser(projectId: string, conversationId: string): Promise<void> {
    if (!browserbaseConfigured()) return;
    const db = createAdminClient();
    const { data } = await db.from('agent_browser_sessions').select('id').eq('project_id', projectId).eq('conversation_id', conversationId).eq('status', 'open');
    for (const row of (data ?? []) as Array<{ id: string }>) await finishBrowserSession(db, row.id).catch(() => undefined);
}

/**
 * Release browsers nobody has used for a while (a chat that went quiet). For
 * the cron. A run's browser waits much longer: the run may be paused for a
 * person to approve a submit, with the form filled in on the page; a finished
 * run releases its own.
 */
export async function sweepIdleBrowsers(idleMs = IDLE_RELEASE_MS): Promise<number> {
    if (!browserbaseConfigured()) return 0;
    const db = createAdminClient();
    const chatCutoff = new Date(Date.now() - idleMs).toISOString();
    const runCutoff = new Date(Date.now() - RUN_IDLE_RELEASE_MS).toISOString();
    const { data } = await db.from('agent_browser_sessions').select('id, surface, last_used_at').eq('status', 'open').lt('last_used_at', chatCutoff).limit(200);
    let released = 0;
    for (const row of (data ?? []) as Array<{ id: string; surface: string | null; last_used_at: string }>) {
        if (row.surface === 'run' && row.last_used_at >= runCutoff) continue;
        try { await finishBrowserSession(db, row.id); released += 1; } catch { /* next time */ }
    }
    return released;
}

// ── Running a call ──────────────────────────────────────────────────────────

async function fillPlaceholders(db: Db, text: string, host: string, ctx: BrowserCallContext, tool: string): Promise<string> {
    const names = placeholderNames(text);
    if (names.length === 0) return text;
    const values = new Map<string, string>();
    for (const name of names) {
        values.set(name, await revealSecret(db, name, host, {
            organizationId: ctx.organizationId,
            projectId: ctx.projectId,
            externalUserId: ctx.endUserId?.trim() || null,
            agentId: ctx.agentId,
            conversationId: ctx.conversationId ?? null,
            surface: ctx.surface,
            tool,
        }));
    }
    return text.replace(PLACEHOLDER_RE, (_, name: string) => values.get(name) ?? '');
}

async function listSavedLogins(db: Db, ctx: BrowserCallContext): Promise<BrowserOutcome> {
    const user = ctx.endUserId?.trim() || null;
    const [secrets, files] = await Promise.all([usableSecrets(db, ctx.projectId, user), usableFiles(db, ctx.projectId, user)]);
    if (secrets.length === 0 && files.length === 0) {
        return { ok: true, output: 'Nothing is saved for this person yet. If a site needs them to sign in, or a form needs their CV, ask them to add it to their vault.' };
    }
    const lines: string[] = [];
    if (secrets.length > 0) {
        lines.push('Logins and secrets (type the placeholder; the value is filled in on the page):', ...secrets.map((s) => `- {{vault.${s.name}}}: works on ${s.allowed_hosts.join(', ')}${s.description ? ` (${s.description})` : ''}`));
    }
    if (files.length > 0) {
        if (lines.length) lines.push('');
        lines.push('Files (attach with browser_upload and the name):', ...files.map((f) => `- ${f.name}: ${f.filename}, ${Math.max(1, Math.round(f.size_bytes / 1024))} KB${f.allowed_hosts ? `, only on ${f.allowed_hosts.join(', ')}` : ''}${f.description ? ` (${f.description})` : ''}`));
    }
    return { ok: true, output: lines.join('\n') };
}

/**
 * Runs in the page: the file field for an element (the field itself, one
 * inside it, the one its label is for, or the only one near it), marked
 * data-cencori-upload. False when there's none.
 */
export function markUploadField(el: Element): boolean {
    document.querySelectorAll('[data-cencori-upload]').forEach((e) => e.removeAttribute('data-cencori-upload'));
    const isFile = (e: Element | null | undefined): e is HTMLInputElement => !!e && e.tagName === 'INPUT' && (e as HTMLInputElement).type === 'file';
    let field: HTMLInputElement | null = null;
    if (isFile(el)) field = el;
    if (!field) field = el.querySelector('input[type=file]');
    if (!field && el.tagName === 'LABEL') {
        const control = (el as HTMLLabelElement).control;
        if (isFile(control)) field = control;
    }
    let parent = el.parentElement;
    for (let i = 0; i < 6 && !field && parent; i += 1, parent = parent.parentElement) {
        const inside = parent.querySelectorAll('input[type=file]');
        if (inside.length === 1) field = inside[0] as HTMLInputElement;
        else if (inside.length > 1) break;
    }
    if (!field) return false;
    field.setAttribute('data-cencori-upload', '1');
    return true;
}

/** Runs in the page: put a file in a file field, as if chosen, and tell the page. */
export function setFieldFile(input: Element, base64: string, filename: string, type: string): number {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], filename, { type, lastModified: Date.now() }));
    const field = input as HTMLInputElement;
    field.files = transfer.files;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return field.files?.length ?? 0;
}

/**
 * Run one browser tool call. Never throws: a failure comes back as text the
 * model can act on.
 */
export async function runBrowserTool(name: string, argsJson: string, ctx: BrowserCallContext, config: BrowserToolConfig): Promise<BrowserOutcome> {
    const db = createAdminClient();
    try {
        const args = parseArgs(argsJson);
        if (name === LIST_SAVED_LOGINS) return await listSavedLogins(db, ctx);
        if (!browserbaseConfigured()) return fail('The browser isn\'t available on this server yet.');
        const conversationId = ctx.conversationId?.trim();
        if (!conversationId) return fail('The browser needs a conversation to belong to.');

        if (name === BROWSER_SUBMIT && config.confirm_submits && ctx.surface !== 'run' && args.person_confirmed !== true) {
            return fail('Not submitted. Tell the person exactly what you\'re about to submit and ask them to confirm; once they say yes, call browser_submit again with person_confirmed: true.');
        }

        const open = await connectBrowser(db, ctx, conversationId);
        try {
            const page = await activePage(open.browser);
            let note: string | undefined;

            if (name === BROWSER_OPEN) {
                const url = checkOpenUrl(args.url, config);
                await page.goto(url.toString(), { waitUntil: 'domcontentloaded' });
                await settle(page);
            } else if (name === BROWSER_READ) {
                // Just read it.
            } else if (name === BROWSER_BACK) {
                await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
                await settle(page);
            } else if (name === BROWSER_SCROLL) {
                const down = args.direction !== 'up';
                await page.evaluate((d: boolean) => window.scrollBy(0, (d ? 1 : -1) * Math.round(window.innerHeight * 0.85)), down);
                await settle(page);
            } else if (name === BROWSER_PRESS) {
                const key = String(args.key ?? '');
                if (!ALLOWED_KEYS.has(key)) throw new BrowserToolError(`Press one of: ${[...ALLOWED_KEYS].join(', ')}.`);
                await page.keyboard.press((key === 'Space' ? ' ' : key) as KeyInput);
                await settle(page);
            } else {
                const ref = refArg(args);
                const element = await elementFor(page, ref);
                if (name === BROWSER_CLICK || name === BROWSER_SUBMIT) {
                    if (name === BROWSER_CLICK && config.confirm_submits) {
                        const looksLikeSubmit = await element.evaluate((el, words: string) => {
                            const e = el as HTMLElement & { form?: HTMLFormElement | null; value?: string };
                            const type = (e.getAttribute('type') || '').toLowerCase();
                            const text = `${e.innerText || ''} ${e.getAttribute('aria-label') || ''} ${e.value || ''}`;
                            return type === 'submit' || (e.tagName === 'BUTTON' && (!type || type === 'submit') && Boolean(e.form)) || new RegExp(words, 'i').test(text);
                        }, SUBMIT_WORDS.source);
                        if (looksLikeSubmit) throw new BrowserToolError('That button sends something on the person\'s behalf: use browser_submit, which asks them first.');
                    }
                    await element.scrollIntoView().catch(() => undefined);
                    await element.click();
                    await settle(page);
                    if (name === BROWSER_SUBMIT) note = `Submitted: ${String(args.summary ?? '').slice(0, 200)}. Check the page below for whether it went through.`;
                } else if (name === BROWSER_TYPE) {
                    if (typeof args.text !== 'string') throw new BrowserToolError('Say what to type.');
                    const host = new URL(page.url()).hostname;
                    const text = await fillPlaceholders(db, args.text, host, ctx, BROWSER_TYPE);
                    await element.scrollIntoView().catch(() => undefined);
                    await element.click({ count: 3 }).catch(() => undefined);
                    await element.evaluate((el) => {
                        const e = el as HTMLInputElement;
                        if ('value' in e) {
                            e.value = '';
                            e.dispatchEvent(new Event('input', { bubbles: true }));
                        } else if ((el as HTMLElement).isContentEditable) (el as HTMLElement).textContent = '';
                    });
                    await element.type(text, { delay: 15 });
                    if (args.press_enter === true) {
                        await page.keyboard.press('Enter');
                        await settle(page);
                    }
                } else if (name === BROWSER_UPLOAD) {
                    const fileName = String(args.file ?? '').trim();
                    if (!fileName) throw new BrowserToolError('Say which saved file to attach (list_saved_logins lists them).');
                    await pageShim(page);
                    const found = await element.evaluate(markUploadField);
                    if (!found) throw new BrowserToolError(`[${ref}] isn't a file field, and there's no single file field next to it. Read the page and give the file field's ref.`);
                    const field = await page.$('[data-cencori-upload="1"]');
                    if (!field) throw new BrowserToolError('The file field went away. Read the page again.');
                    const host = new URL(page.url()).hostname;
                    const file = await readVaultFile(db, fileName, host, {
                        organizationId: ctx.organizationId,
                        projectId: ctx.projectId,
                        externalUserId: ctx.endUserId?.trim() || null,
                        agentId: ctx.agentId,
                        conversationId: ctx.conversationId ?? null,
                        surface: ctx.surface,
                        tool: BROWSER_UPLOAD,
                    });
                    const attached = await field.evaluate(setFieldFile, file.bytes.toString('base64'), file.filename, file.contentType);
                    if (attached !== 1) throw new BrowserToolError('The page didn\'t take the file. Try its upload button\'s ref instead.');
                    await settle(page);
                    note = `Attached ${file.filename} (${fileName}). Check the page below shows it before submitting.`;
                } else if (name === BROWSER_SELECT) {
                    const option = String(args.option ?? '').trim();
                    if (!option) throw new BrowserToolError('Say which option to choose.');
                    const value = await element.evaluate((el, wanted: string) => {
                        const select = el as HTMLSelectElement;
                        if (!select.options) return null;
                        const match = Array.from(select.options).find((o) => o.text.trim().toLowerCase() === wanted.toLowerCase())
                            ?? Array.from(select.options).find((o) => o.text.trim().toLowerCase().includes(wanted.toLowerCase()));
                        return match ? match.value : null;
                    }, option);
                    if (value === null) throw new BrowserToolError(`[${ref}] has no option "${option}". Its options are listed on the page.`);
                    await element.select(value);
                    await settle(page);
                } else {
                    return fail(`There's no browser tool called ${name}.`);
                }
            }

            const snapshot = await snapshotOf(await activePage(open.browser));
            const masks = await secretValuesForMasking(db, { organizationId: ctx.organizationId, projectId: ctx.projectId, externalUserId: ctx.endUserId?.trim() || null });
            return { ok: true, output: redactSecrets(formatSnapshot(snapshot, note), masks) };
        } finally {
            // Keep the browser for the next call; just let go of it.
            await open.browser.disconnect().catch(() => undefined);
        }
    } catch (error) {
        if (error instanceof BrowserToolError || error instanceof VaultError) return fail(error.message);
        if (error instanceof BrowserbaseError) {
            console.error('[browser]', error.message);
            return fail(error.status === 429 ? 'Too many browsers are open right now. Try again in a minute.' : 'The browser couldn\'t start. Try again in a moment.');
        }
        const message = error instanceof Error ? error.message : 'unknown error';
        if (/timeout/i.test(message)) return fail('The page took too long to respond. Read it again, or try another way.');
        console.error('[browser]', message);
        return fail(`That didn't work: ${message.slice(0, 200)}`);
    }
}
