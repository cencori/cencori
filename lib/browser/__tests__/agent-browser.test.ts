import { describe, expect, test } from 'vitest';
import { browserDefinitions, browserNeedsApproval, BROWSER_SUBMIT, BROWSER_CLICK, buildBrowserConfig, checkOpenUrl, markUploadField, proxyChargeMb, setFieldFile, formatSnapshot, pageSnapshot, readBrowserConfig } from '../agent-browser';

describe('checkOpenUrl', () => {
    test('adds https and keeps public pages', () => {
        expect(checkOpenUrl('www.linkedin.com/jobs', {}).toString()).toBe('https://www.linkedin.com/jobs');
    });
    test('refuses non-web schemes, local and bare-IP hosts', () => {
        for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'http://localhost:3000', 'http://127.0.0.1', 'http://169.254.169.254/latest', 'http://printer.local', 'http://[::1]/']) {
            expect(() => checkOpenUrl(bad, {}), bad).toThrow();
        }
    });
    test('keeps to the owner\'s allowed sites, subdomains included', () => {
        const config = { allowed_sites: ['linkedin.com'] };
        expect(checkOpenUrl('https://www.linkedin.com/', config).hostname).toBe('www.linkedin.com');
        expect(() => checkOpenUrl('https://evillinkedin.com/', config)).toThrow();
    });
});

describe('proxyChargeMb', () => {
    test('rounds up to whole MB, nothing for none', () => {
        expect(proxyChargeMb(0)).toBe(0);
        expect(proxyChargeMb(1)).toBe(1);
        expect(proxyChargeMb(1_000_000)).toBe(1);
        expect(proxyChargeMb(4_200_000)).toBe(5);
    });
});

describe('config', () => {
    test('read: true-ish, confirm_submits, allowed sites normalised', () => {
        expect(readBrowserConfig({ confirm_submits: true, allowed_sites: ['https://Indeed.com/x'] })).toEqual({ confirm_submits: true, allowed_sites: ['indeed.com'] });
        expect(readBrowserConfig(null)).toBeNull();
    });
    test('build refuses a bad site list', () => {
        expect(buildBrowserConfig({ allowed_sites: ['not a host'] }).ok).toBe(false);
        expect(buildBrowserConfig({}).ok).toBe(true);
    });
    test('only browser_submit waits, and only with confirm_submits', () => {
        expect(browserNeedsApproval(BROWSER_SUBMIT, { confirm_submits: true })).toBe(true);
        expect(browserNeedsApproval(BROWSER_CLICK, { confirm_submits: true })).toBe(false);
        expect(browserNeedsApproval(BROWSER_SUBMIT, {})).toBe(false);
    });
    test('browser_submit asks for person_confirmed only when confirming submits', () => {
        const submit = (config: object) => browserDefinitions(config).find((d) => d.function.name === BROWSER_SUBMIT)!.function.parameters as { properties: Record<string, unknown> };
        expect(submit({ confirm_submits: true }).properties.person_confirmed).toBeDefined();
        expect(submit({}).properties.person_confirmed).toBeUndefined();
    });
});

// A real Chromium: BROWSER_TESTS=1 npx vitest run lib/browser
describe.skipIf(!process.env.BROWSER_TESTS)('in a real page', () => {
    const html = `<!doctype html><title>Sign in</title>
        <h1>Welcome back</h1><p>Sign in to apply.</p>
        <form><label for="e">Email</label><input id="e" type="email" required>
        <label>Password <input type="password" name="pw"></label>
        <select aria-label="Country"><option>Nigeria</option><option>Ghana</option></select>
        <label><input type="checkbox" checked> Remember me</label>
        <input type="hidden" name="csrf" value="x">
        <button type="submit">Sign in</button></form>
        <a href="/forgot">Forgot password?</a><button style="display:none">Hidden</button>`;

    test('numbers visible elements, describes them, never shows a password', async () => {
        const puppeteer = (await import('puppeteer')).default;
        const browser = await puppeteer.launch({ headless: true });
        try {
            const page = await browser.newPage();
            await page.setContent(html);
            await page.type('input[name=pw]', 'hunter2-secret');
            await page.type('#e', 'ada@example.com');
            const snap = await page.evaluate(pageSnapshot, 150, 6000);
            const text = formatSnapshot(snap);
            expect(snap.elements.map((e) => e.ref)).toEqual([1, 2, 3, 4, 5, 6]);
            expect(text).toContain('[1] textbox "Email" (email) value="ada@example.com" required');
            expect(text).toContain('[2] textbox "Password" (password) value="••••••••"');
            expect(text).not.toContain('hunter2');
            expect(text).toContain('[3] select "Country" value="Nigeria" options: "Nigeria", "Ghana"');
            expect(text).toContain('[4] checkbox "Remember me" checked');
            expect(text).toContain('[5] button "Sign in" (submits the form)');
            expect(text).toContain('[6] link "Forgot password?" → /forgot');
            expect(text).not.toContain('Hidden');
            expect(text).not.toContain('csrf');
            // Refs land on the elements, so the tools can find them again.
            expect(await page.$eval('[data-cencori-ref="2"]', (el) => el.getAttribute('name'))).toBe('pw');
            // A second read renumbers from scratch.
            const again = await page.evaluate(pageSnapshot, 150, 6000);
            expect(again.elements.length).toBe(6);
            expect(await page.$$eval('[data-cencori-ref]', (els) => els.length)).toBe(6);
        } finally {
            await browser.close();
        }
    }, 60_000);

    test('finds a hidden file field behind its upload button and attaches a file the page receives', async () => {
        const puppeteer = (await import('puppeteer')).default;
        const browser = await puppeteer.launch({ headless: true });
        try {
            const page = await browser.newPage();
            await page.setContent(`<!doctype html><title>Apply</title>
                <form><div class="drop"><p>Resume / CV</p>
                <input type="file" id="cv" accept=".pdf" style="display:none" required>
                <button type="button" onclick="document.getElementById('cv').click()">Attach resume</button></div>
                <p id="got"></p></form>
                <script>document.getElementById('cv').addEventListener('change', (e) => {
                    const f = e.target.files[0]; f.text().then((t) => { document.getElementById('got').textContent = f.name + '|' + f.type + '|' + t; });
                });</script>`);
            const snap = await page.evaluate(pageSnapshot, 150, 6000);
            const text = formatSnapshot(snap);
            // The visible button, then the hidden field, labelled by what's around it.
            expect(text).toContain('[1] button "Attach resume"');
            expect(text).toMatch(/\[2\] file "Resume \/ CV[^"]*" required/);
            // Given the button's ref, it finds the field next to it.
            const button = (await page.$('[data-cencori-ref="1"]'))!;
            expect(await button.evaluate(markUploadField)).toBe(true);
            const field = (await page.$('[data-cencori-upload="1"]'))!;
            expect(await field.evaluate((el) => el.id)).toBe('cv');
            const attached = await field.evaluate(setFieldFile, Buffer.from('%PDF-1.4 hello').toString('base64'), 'Ada CV.pdf', 'application/pdf');
            expect(attached).toBe(1);
            await page.waitForFunction(() => document.getElementById('got')!.textContent !== '');
            expect(await page.$eval('#got', (el) => el.textContent)).toBe('Ada CV.pdf|application/pdf|%PDF-1.4 hello');
            // Nothing to attach to: no file field anywhere near.
            await page.setContent('<button>Next</button>');
            expect(await (await page.$('button'))!.evaluate(markUploadField)).toBe(false);
        } finally {
            await browser.close();
        }
    }, 60_000);
});
