/** @vitest-environment node */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn(), pricingFromDB: vi.fn() }));

vi.mock('@/lib/security/outbound-url', () => ({ safeProviderFetch: mocks.safeFetch }));
vi.mock('@/lib/providers/byok-store', () => ({ resolveProviderKeyRow: vi.fn() }));
vi.mock('@/lib/encryption', () => ({ decryptApiKey: vi.fn() }));
vi.mock('@/lib/providers/pricing', () => ({ getPricingFromDB: mocks.pricingFromDB }));

import { evaluateGraysonJudgment, priceGraysonJudgment } from '../grayson';
import type { JudgmentRequest } from '../typesafe';

function reply(body: unknown, status = 200, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers });
}

const noul: JudgmentRequest = {
    model: 'grayson-1',
    state: 'x',
    questions: { suspicious: { type: 'noul', instructions: 'Suspicious?' } },
};

beforeEach(() => vi.resetAllMocks());

describe('evaluateGraysonJudgment', () => {
    it('sends plain-text questions under safe names and restores the ids', async () => {
        mocks.safeFetch.mockResolvedValue(reply({
            model: 'grayson-1',
            answers: { q0: { type: 'noul', noul: 0.97 }, q1: { type: 'choice', probabilities: { fraud: 0.84, support: 0.16 } } },
            usage: { input_tokens: 212 },
        }));
        const result = await evaluateGraysonJudgment('key', {
            model: 'grayson-1',
            state: { amount: 9900 },
            questions: {
                'is-fraud?': { type: 'noul', instructions: 'Fraud?', criteria: { true: 'Looks structured', false: null } },
                team: { type: 'choice', instructions: 'Team?', criteria: { fraud: null, support: 'Help desk' } },
            },
        });
        const [url, init] = mocks.safeFetch.mock.calls[0];
        expect(url).toBe('https://api.muken.ai/v1/systemone');
        expect(init.headers.Authorization).toBe('Bearer key');
        expect(JSON.parse(init.body)).toEqual({
            model: 'grayson-1',
            state: { amount: 9900 },
            questions: {
                q0: { type: 'noul', instructions: 'Fraud?\nYes: Looks structured' },
                q1: { type: 'choice', instructions: 'Team?', criteria: { fraud: 'fraud', support: 'Help desk' } },
            },
        });
        expect(result).toEqual({
            model: 'grayson-1',
            answers: {
                'is-fraud?': { type: 'noul', noul: 0.97 },
                team: { type: 'choice', choice: 'fraud', confidence: 0.68, probabilities: { fraud: 0.84, support: 0.16 } },
            },
            usage: { input_tokens: 212, output_tokens: 0 },
        });
    });

    // Probabilities, score and confidence as api.typesafe.ai returned them for
    // jev-1.14.0 on 2026-12-23 (rounded to 2 decimals upstream).
    it.each([
        [[0.45, 0.5, 0.05], 0.61, 0.25],
        [[0.1, 0.15, 0.75], 1.65, 0.48],
        [[0.01, 0.69, 0.28, 0.02, 0], 1.32, 0.72],
        [[0.02, 0.14, 0.19, 0.56, 0.09], 2.56, 0.48],
    ])('derives score and confidence the way Jev does: %j', async (values, score, confidence) => {
        mocks.safeFetch.mockResolvedValue(reply({
            answers: { q0: { type: 'score', probabilities: Object.fromEntries(values.map((v, i) => [String(i), v])) } },
            usage: { input_tokens: 10 },
        }));
        const levels = values.map((_, i) => `level ${i}`);
        const { answers } = await evaluateGraysonJudgment('key', {
            state: 'x', questions: { risk: { type: 'score', instructions: 'Risk?', criteria: levels } },
        });
        const risk = answers.risk as { score: number; confidence: number; legend: Record<string, string> };
        expect(Math.abs(risk.score - score)).toBeLessThan(0.02);
        expect(Math.abs(risk.confidence - confidence)).toBeLessThan(0.02);
        expect(risk.legend['1']).toBe('level 1');
    });

    it('retries while Muken is starting up', async () => {
        mocks.safeFetch
            .mockResolvedValueOnce(reply({ error: { message: 'warming' } }, 503, { 'retry-after': '0' }))
            .mockResolvedValueOnce(reply({ answers: { q0: { type: 'noul', noul: 0.1 } }, usage: { input_tokens: 5 } }));
        const result = await evaluateGraysonJudgment('key', noul);
        expect(mocks.safeFetch).toHaveBeenCalledTimes(2);
        expect(result.answers.suspicious).toEqual({ type: 'noul', noul: 0.1 });
    });

    it('reports rate limits, bad keys and unusable answers', async () => {
        mocks.safeFetch.mockImplementation(async () => reply({}, 429, { 'retry-after': '0' }));
        await expect(evaluateGraysonJudgment('key', noul)).rejects.toMatchObject({ status: 429, code: 'rate_limited' });
        expect(mocks.safeFetch).toHaveBeenCalledTimes(3);
        mocks.safeFetch.mockImplementation(async () => reply({}, 401));
        await expect(evaluateGraysonJudgment('key', noul)).rejects.toMatchObject({ code: 'provider_auth' });
        mocks.safeFetch.mockImplementation(async () => reply({ answers: {} }));
        await expect(evaluateGraysonJudgment('key', noul)).rejects.toMatchObject({ code: 'upstream_error' });
    });

    it('rejects what Grayson cannot take before calling it', async () => {
        await expect(evaluateGraysonJudgment('key', {
            state: 'x', questions: { t: { type: 'choice', instructions: 'T?', criteria: { only: null } } },
        })).rejects.toMatchObject({ code: 'invalid_questions', status: 400 });
        await expect(evaluateGraysonJudgment('key', { ...noul, state: 'é'.repeat(33_000) }))
            .rejects.toMatchObject({ code: 'context_exceeded', status: 400 });
        expect(mocks.safeFetch).not.toHaveBeenCalled();
    });
});

it('prices input tokens from the muken row', async () => {
    mocks.pricingFromDB.mockResolvedValue({ inputPer1KTokens: 0.0000175 });
    await expect(priceGraysonJudgment('grayson-1', 1_000_000)).resolves.toBeCloseTo(0.0175, 8);
    expect(mocks.pricingFromDB).toHaveBeenCalledWith('muken', 'grayson-1');
});
