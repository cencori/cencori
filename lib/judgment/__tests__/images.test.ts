import { describe, expect, it } from 'vitest';
import { validateJudgmentImages } from '@/lib/judgment/typesafe';

const png = 'data:image/png;base64,iVBORw0KGgo=';

describe('judgment images', () => {
    it('accepts data URLs and type + base64 objects', () => {
        expect(validateJudgmentImages([png, { content_type: 'image/JPEG', base64: '/9j/4AAQ' }])).toEqual([png, { content_type: 'image/jpeg', base64: '/9j/4AAQ' }]);
        expect(validateJudgmentImages(undefined)).toBeUndefined();
        expect(validateJudgmentImages([])).toBeUndefined();
    });
    it('refuses remote URLs, other types and more than four', () => {
        expect(() => validateJudgmentImages(['https://x.test/a.png'])).toThrow(/data URL/);
        expect(() => validateJudgmentImages(['data:image/gif;base64,R0lG'])).toThrow(/PNG, JPEG or WebP/);
        expect(() => validateJudgmentImages([png, png, png, png, png])).toThrow(/At most 4/);
    });
    it('refuses an image over 4 MiB', () => {
        expect(() => validateJudgmentImages([`data:image/png;base64,${'A'.repeat(6_000_000)}`])).toThrow(/4 MiB/);
    });
});
