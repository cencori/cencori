// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The chat page as visitors get it: public/widget-frame.js run on the page's config. */
const source = readFileSync(join(process.cwd(), 'public/widget-frame.js'), 'utf8');
const appearance = { title: 'Onboarding Agent', greeting: 'Hello there', accent: '#111111', theme: 'auto' };

function open(config: Record<string, unknown> = {}) {
    document.body.innerHTML = '<div id="app"></div><script id="cencori-widget-config" type="application/json"></script>';
    document.getElementById('cencori-widget-config')!.textContent = JSON.stringify({ key: 'cwk_test', mode: 'inline', preview: null, share: null, appearance, ...config });
    new Function(source)();
}

async function say(text: string) {
    const input = document.querySelector('textarea')!;
    input.value = text;
    input.dispatchEvent(new Event('input'));
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector('.error')).not.toBeNull());
    return document.querySelector('.error')!.textContent;
}

const paused = { error: { code: 'plan_paused', message: 'Renew Pro to resume.' } };

beforeEach(() => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(paused), { status: 402 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('the website chat page', () => {
    it('opens with the greeting, or with nothing when it was cleared', () => {
        open();
        expect(document.querySelector('.list')!.textContent).toBe('Hello there');
        open({ appearance: { ...appearance, greeting: '' } });
        expect(document.querySelector('.list')!.children).toHaveLength(0);
    });

    it('tells the owner why a preview failed', async () => {
        open({ preview: 'token' });
        expect(await say('hello')).toBe('Renew Pro to resume.');
    });

    it('never tells a visitor, on a website or a shared link', async () => {
        open();
        expect(await say('hello')).toBe('Something went wrong. Try again.');
        open({ share: 'token' });
        expect(await say('hello')).toBe('Something went wrong. Try again.');
    });
});
