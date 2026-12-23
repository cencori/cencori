/** @vitest-environment node */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { keepProviderConnectionsOpen } from './outbound-keep-alive';

const KEY = Symbol.for('undici.globalDispatcher.1');
const holder = globalThis as unknown as Record<symbol, { dispatch: (...args: unknown[]) => boolean }>;

describe('keepProviderConnectionsOpen', () => {
    let server: Server;
    let original: (typeof holder)[symbol];
    beforeAll(async () => {
        void globalThis.Response;
        original = holder[KEY];
        server = createServer((_req, res) => res.end('ok'));
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });
    afterAll(() => {
        holder[KEY] = original;
        server.close();
    });

    it('takes over HTTPS calls only, once', async () => {
        const internal = vi.spyOn(original, 'dispatch');
        expect(keepProviderConnectionsOpen()).toBe(true);
        const patient = holder[KEY];
        expect(patient).not.toBe(original);
        expect(keepProviderConnectionsOpen()).toBe(true);
        expect(holder[KEY]).toBe(patient);

        const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
        expect(await response.text()).toBe('ok');
        expect(internal).toHaveBeenCalledTimes(1);

        await fetch('https://127.0.0.1:1/').catch(() => undefined);
        expect(internal).toHaveBeenCalledTimes(1);
    });
});
