import { describe, expect, test } from 'vitest';
import { deTokenize } from '@/lib/safety/custom-data-rules';
import { hidePII, restoreToolArguments, withPlaceholderNote } from '@/lib/safety/pii-redaction';

const TEXT = 'Write to jane@example.com or 555-123-4567, card 4242 4242 4242 4242, SSN 123-45-6789.';

describe('hiding PII from the model', () => {
    test('hides every kind and restores the text exactly', () => {
        const map = new Map<string, string>();
        const hidden = hidePII(TEXT, map, 'p1');
        expect(hidden).toMatch(/^Write to \[EMAIL_\w{8}\] or \[PHONE_\w{8}\], card \[CARD_\w{8}\], SSN \[SSN_\w{8}\]\.$/);
        expect(deTokenize(hidden, map)).toBe(TEXT);
    });

    test('hiding hidden text changes nothing', () => {
        const map = new Map<string, string>();
        const once = hidePII(TEXT, map, 'p1');
        expect(hidePII(once, map, 'p1')).toBe(once);
        expect(map.size).toBe(4);
    });

    test('a placeholder always means the same value, and differs by value and project', () => {
        const hide = (text: string, scope = 'p1') => hidePII(text, new Map(), scope);
        expect(hide('a@x.co then b@x.co').split(' ')[2]).toBe(hide('b@x.co'));
        expect(hide('a@x.co')).not.toBe(hide('b@x.co'));
        expect(hide('a@x.co')).not.toBe(hide('a@x.co', 'p2'));
    });

    test('tool arguments get the real value, brackets or not, and stay JSON', () => {
        const map = new Map([['[EMAIL_abcdefgh]', 'jane dot\ndoe at example dot com']]);
        const args = restoreToolArguments('{"to":"[EMAIL_abcdefgh]","cc":"EMAIL_abcdefgh"}', map);
        expect(JSON.parse(args)).toEqual({ to: 'jane dot\ndoe at example dot com', cc: 'jane dot\ndoe at example dot com' });
    });

    test('the note goes after the leading system messages', () => {
        const roles = withPlaceholderNote([{ role: 'system', content: 'a' }, { role: 'user', content: 'b' }]);
        expect(roles.map((m) => m.role)).toEqual(['system', 'system', 'user']);
        expect(roles[0].content).toBe('a');
    });
});
