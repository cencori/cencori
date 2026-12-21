import { describe, expect, it } from 'vitest';
import { apiErrorCode, apiErrorMessage } from './utils';

describe('apiErrorMessage', () => {
    it('prefers the readable message over a flat code', () => {
        const body = { error: 'end_user_required', message: 'This project charges its customers.' };
        expect(apiErrorMessage(body, 'x')).toBe('This project charges its customers.');
        expect(apiErrorCode(body)).toBe('end_user_required');
    });
    it('reads the nested shape', () => {
        const body = { error: { message: 'Bad model', code: 'invalid_model' } };
        expect(apiErrorMessage(body, 'x')).toBe('Bad model');
        expect(apiErrorCode(body)).toBe('invalid_model');
    });
    it('keeps a bare error string as the message, with no code', () => {
        expect(apiErrorMessage({ error: 'Invalid API key' }, 'x')).toBe('Invalid API key');
        expect(apiErrorCode({ error: 'Invalid API key' })).toBeUndefined();
    });
    it('falls back when the body is empty', () => {
        expect(apiErrorMessage(null, 'Request failed')).toBe('Request failed');
    });
});
