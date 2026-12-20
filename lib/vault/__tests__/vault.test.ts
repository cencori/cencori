import { describe, expect, test } from 'vitest';
import { hostAllowed, normalizeHosts, parseVaultId, placeholderNames, redactSecrets, validateSecretName, VaultError } from '../vault';

describe('normalizeHosts', () => {
    test('reduces URLs to hosts, lowercases, drops wildcards and repeats', () => {
        expect(normalizeHosts(['https://www.LinkedIn.com/login', '*.indeed.com', 'indeed.com', 'jobs.example.co.uk.'])).toEqual(['www.linkedin.com', 'indeed.com', 'jobs.example.co.uk']);
    });
    test('accepts a comma or space separated string', () => {
        expect(normalizeHosts('linkedin.com, indeed.com')).toEqual(['linkedin.com', 'indeed.com']);
    });
    test('refuses no hosts, bare words, paths and too many', () => {
        expect(() => normalizeHosts([])).toThrow(VaultError);
        expect(() => normalizeHosts(['localhost'])).toThrow(VaultError);
        expect(() => normalizeHosts(['linkedin.com/login'])).toThrow(VaultError);
        expect(() => normalizeHosts(Array.from({ length: 17 }, (_, i) => `a${i}.com`))).toThrow(VaultError);
    });
});

describe('hostAllowed', () => {
    const allowed = ['linkedin.com'];
    test('the host and its subdomains', () => {
        expect(hostAllowed('linkedin.com', allowed)).toBe(true);
        expect(hostAllowed('www.linkedin.com', allowed)).toBe(true);
        expect(hostAllowed('WWW.LINKEDIN.COM.', allowed)).toBe(true);
    });
    test('never a look-alike', () => {
        expect(hostAllowed('evillinkedin.com', allowed)).toBe(false);
        expect(hostAllowed('linkedin.com.evil.io', allowed)).toBe(false);
        expect(hostAllowed('com', allowed)).toBe(false);
    });
});

test('placeholderNames finds each name once, spaces allowed', () => {
    expect(placeholderNames('{{vault.email}} then {{ vault.password }} and {{vault.email}} but not {{vault.Bad}} or {vault.x}')).toEqual(['email', 'password']);
});

test('redactSecrets puts placeholders back, longest value first, ignores tiny values', () => {
    const revealed = new Map([['password', 'hunter2-long'], ['pin', 'hunter2'], ['tiny', 'ab']]);
    expect(redactSecrets('typed hunter2-long, then hunter2, ab', revealed)).toBe('typed {{vault.password}}, then {{vault.pin}}, ab');
});

test('validateSecretName', () => {
    expect(validateSecretName('linkedin_password')).toBe('linkedin_password');
    for (const bad of ['', 'Linkedin', '1abc', 'has-dash', 'a'.repeat(65), 7]) expect(() => validateSecretName(bad)).toThrow(VaultError);
});

test('parseVaultId takes vault_<uuid> or a bare uuid', () => {
    const id = '3f2b1c4d-1111-4222-8333-944455556666';
    expect(parseVaultId(`vault_${id}`)).toBe(id);
    expect(parseVaultId(id.toUpperCase())).toBe(id);
    expect(parseVaultId('vault_nope')).toBeNull();
});
