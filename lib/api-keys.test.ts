import { describe, expect, it } from 'vitest';
import { extractCencoriApiKeyFromHeaders } from '@/lib/api-keys';

class MockHeaders implements Pick<Headers, 'get'> {
    private readonly values: Record<string, string>;

    constructor(values: Record<string, string>) {
        this.values = Object.fromEntries(
            Object.entries(values).map(([key, value]) => [key.toLowerCase(), value])
        );
    }

    get(name: string): string | null {
        return this.values[name.toLowerCase()] ?? null;
    }
}

describe('extractCencoriApiKeyFromHeaders', () => {
    it('returns explicit CENCORI_API_KEY header', () => {
        const headers = new MockHeaders({ CENCORI_API_KEY: 'csk_test_abc123' });
        expect(extractCencoriApiKeyFromHeaders(headers)).toBe('csk_test_abc123');
    });

    it('returns the Cencori-Api-Key header', () => {
        const headers = new MockHeaders({ 'Cencori-Api-Key': ' csk_test_new ' });
        expect(extractCencoriApiKeyFromHeaders(headers)).toBe('csk_test_new');
    });

    it('prefers Cencori-Api-Key, and falls back to CENCORI_API_KEY when it is blank', () => {
        expect(extractCencoriApiKeyFromHeaders(new MockHeaders({ 'Cencori-Api-Key': 'csk_new', CENCORI_API_KEY: 'csk_old' }))).toBe('csk_new');
        expect(extractCencoriApiKeyFromHeaders(new MockHeaders({ 'Cencori-Api-Key': ' ', CENCORI_API_KEY: 'csk_old' }))).toBe('csk_old');
    });

    it('returns known bearer API key formats', () => {
        const headers = new MockHeaders({ Authorization: 'Bearer cpk_abc123' });
        expect(extractCencoriApiKeyFromHeaders(headers)).toBe('cpk_abc123');
    });

    it('returns opaque non-JWT bearer tokens for legacy API keys', () => {
        const headers = new MockHeaders({ Authorization: 'Bearer sk_live_legacyKey123' });
        expect(extractCencoriApiKeyFromHeaders(headers)).toBe('sk_live_legacyKey123');
    });

    it('does not treat JWT bearer tokens as API keys', () => {
        const headers = new MockHeaders({
            Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature',
        });
        expect(extractCencoriApiKeyFromHeaders(headers)).toBeNull();
    });

    it('supports lowercase bearer scheme', () => {
        const headers = new MockHeaders({ Authorization: 'bearer csk_lowercase_scheme' });
        expect(extractCencoriApiKeyFromHeaders(headers)).toBe('csk_lowercase_scheme');
    });
});
