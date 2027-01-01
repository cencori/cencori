import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_PROVIDERS } from '../config';
import { getModelDisplayPrice } from '../display-pricing';
import { getFallbackChain } from '../failover';
import { openAICompatibleCacheParams, openAICompatibleReasoningEffort } from '../openai-compatible';
import { isFailoverWorthy } from '@/lib/vision/analyze';
import { ProviderRouter } from '../router';
import { hasZeroRetention } from '../zero-retention';

const models = SUPPORTED_PROVIDERS.find((p) => p.id === 'muken')!.models.filter((m) => m.type.includes('chat'));
const sql = readFileSync('database/brimble/9996_muken_abliterated.sql', 'utf8');

describe("Muken's models with the refusals removed", () => {
    it('go to Muken, not to the provider their name starts with', () => {
        const router = new ProviderRouter();
        expect(models).toHaveLength(8);
        for (const { id } of models) {
            expect(router.detectProvider(id), id).toBe('muken');
            expect(router.normalizeModelName(id, 'muken'), id).toBe(id);
        }
        expect(router.detectProvider('deepseek-v4.1-flash')).toBe('deepseek');
        expect(router.detectProvider('glm-5.3')).toBe('bai');
    });

    it('show the price they are charged at', () => {
        for (const { id, type } of models) {
            const row = new RegExp(`'${id.replaceAll('.', '\\.')}', ([\\d.]+), ([\\d.]+),`).exec(sql);
            const shown = getModelDisplayPrice(id, type);
            expect(shown.inputPerMillion, id).toBeCloseTo(Number(row?.[1]) * 1000, 6);
            expect(shown.outputPerMillion, id).toBeCloseTo(Number(row?.[2]) * 1000, 6);
        }
    });

    it('never fall back to a provider that would refuse, even one the project chose', () => {
        expect(getFallbackChain('muken')).toEqual([]);
        expect(getFallbackChain('muken', 'openai')).toEqual([]);
        // Image requests have a list of their own.
        const down = Object.assign(new Error('503 model_warming'), { status: 503 });
        expect(isFailoverWorthy(down, 'maximo')).toBe(true);
        expect(isFailoverWorthy(down, 'muken')).toBe(false);
    });

    it('ask for usage on a stream, and only for thinking levels they take', () => {
        expect(openAICompatibleCacheParams('muken', {}, { stream: true })).toEqual({ stream_options: { include_usage: true } });
        const effort = (model: string, reasoningEffort: 'none' | 'high') => openAICompatibleReasoningEffort('muken', { model, reasoningEffort });
        expect(effort('glm-5.3-abliterated', 'high')).toBe('high');
        expect(effort('qwen3.8-27b-abliterated', 'high')).toBeUndefined();
        expect(effort('qwen3.8-27b-abliterated', 'none')).toBe('none');
    });

    it('count as zero data retention, as Muken keeps no prompts or replies', () => {
        expect(hasZeroRetention('muken', models[0]!.id)).toBe(true);
    });
});
