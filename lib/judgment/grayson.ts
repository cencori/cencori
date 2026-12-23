/**
 * Judgment API — Muken Grayson client.
 *
 * Grayson is a decision model from Finic, served by Muken: typed questions
 * about a state in, probabilities out, never generated text. Gateway concerns
 * (Cencori auth, access policy, logging, usage) stay in the route; shared
 * request validation lives in ./typesafe.ts.
 *
 * Upstream: POST https://api.muken.ai/v1/systemone (the Jev request format)
 * Docs: https://muken.ai/docs/api/decisions
 *
 * Muken's Jev-format answers carry only probabilities, so this module adds the
 * fields our contract promises (`choice`, `score`, `confidence`, `legend`),
 * computed the way Jev computes them.
 */

import { safeProviderFetch } from '@/lib/security/outbound-url';
import { getPricingFromDB } from '@/lib/providers/pricing';
import {
    estimateTokens,
    isRecord,
    JudgmentRequestError,
    JudgmentUpstreamError,
    type JudgmentQuestion,
    type JudgmentRequest,
} from './typesafe';

export const MUKEN_BASE_URL = 'https://api.muken.ai/v1';
export const MUKEN_PROVIDER = 'muken';
export const MUKEN_MANAGED_ENV_VAR = 'MUKEN_API_KEY';
export const DEFAULT_GRAYSON_MODEL = 'grayson-1';

const MAX_REQUEST_TOKENS = 32_768;
const MAX_STATE_BYTES = 64 * 1024;
const MAX_QUESTIONS = 128;
const MAX_ATTEMPTS = 3;

// ── Request ────────────────────────────────────────────────────

function asText(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Our question → Muken's, which takes plain text where ours also allows JSON or null. */
function toMukenQuestion(id: string, question: JudgmentQuestion): Record<string, unknown> {
    const instructions = asText(question.instructions);
    if (question.type === 'choice') {
        const options = Object.entries(question.criteria as Record<string, unknown>);
        if (options.length < 2) {
            throw new JudgmentRequestError('invalid_questions', `choice question '${id}' needs at least 2 options for Grayson`);
        }
        return {
            type: 'choice',
            instructions,
            // An option with no detail is described by its own name.
            criteria: Object.fromEntries(options.map(([key, detail]) => [key, detail == null || detail === '' ? key : asText(detail)])),
        };
    }
    if (question.type === 'score') {
        return { type: 'score', instructions, criteria: (question.criteria as unknown[]).map(asText) };
    }
    // Muken's noul has no criteria field; keep the caller's rubric in the instructions.
    const rubric = isRecord(question.criteria)
        ? [['Yes', question.criteria.true], ['No', question.criteria.false]]
            .filter(([, detail]) => detail != null && detail !== '')
            .map(([label, detail]) => `${label}: ${asText(detail)}`)
        : [];
    return { type: 'noul', instructions: [instructions, ...rubric].join('\n') };
}

function checkLimits(request: JudgmentRequest): void {
    if (Object.keys(request.questions).length > MAX_QUESTIONS) {
        throw new JudgmentRequestError('invalid_questions', `Grayson takes at most ${MAX_QUESTIONS} questions per request`);
    }
    if (Buffer.byteLength(asText(request.state), 'utf8') > MAX_STATE_BYTES) {
        throw new JudgmentRequestError('context_exceeded', 'Grayson takes a state of at most 64 KiB');
    }
    // Unlike Jev, Grayson counts every question, not just the longest.
    const estimated = estimateTokens(request.state) + estimateTokens(request.questions);
    if (estimated > MAX_REQUEST_TOKENS) {
        throw new JudgmentRequestError(
            'context_exceeded',
            `Estimated ~${estimated.toLocaleString()} tokens exceeds Grayson's ${MAX_REQUEST_TOKENS.toLocaleString()}-token budget (state plus all questions)`,
        );
    }
}

// ── Answers ────────────────────────────────────────────────────

function round(value: number): number {
    return Math.round(value * 10_000) / 10_000;
}

function badAnswer(id: string): JudgmentUpstreamError {
    return new JudgmentUpstreamError(`Muken returned no usable answer for question '${id}'`);
}

function isProbability(value: unknown): value is number {
    return typeof value === 'number' && value >= 0 && value <= 1;
}

/** 1 when all the weight is on one option, 0 when it is spread evenly. */
function choiceConfidence(top: number, options: number): number {
    return round(Math.max(0, (options * top - 1) / (options - 1)));
}

/**
 * 1 minus the average distance from the median level, relative to an even
 * spread. Matches Jev's live answers (checked 2026-12-23); 0 when the weight
 * is spread evenly or wider.
 */
function scoreConfidence(probabilities: number[]): number {
    const levels = probabilities.length;
    const spreadAround = (weights: number[], centre: number) =>
        weights.reduce((sum, weight, level) => sum + weight * Math.abs(level - centre), 0);
    // The median level is the one with the smallest average distance.
    const smallestSpread = (weights: number[]) => Math.min(...weights.map((_, level) => spreadAround(weights, level)));
    const even = smallestSpread(Array.from({ length: levels }, () => 1 / levels));
    return round(Math.max(0, 1 - smallestSpread(probabilities) / even));
}

function toAnswer(id: string, question: JudgmentQuestion, answer: unknown): Record<string, unknown> {
    if (!isRecord(answer)) throw badAnswer(id);
    if (question.type === 'noul') {
        if (!isProbability(answer.noul)) throw badAnswer(id);
        return { type: 'noul', noul: answer.noul };
    }
    const received = answer.probabilities;
    if (!isRecord(received)) throw badAnswer(id);
    const keys = question.type === 'choice'
        ? Object.keys(question.criteria as Record<string, unknown>)
        : (question.criteria as unknown[]).map((_, level) => String(level));
    const values = keys.map((key) => {
        const value = received[key];
        if (!isProbability(value)) throw badAnswer(id);
        return value;
    });
    const probabilities = Object.fromEntries(keys.map((key, index) => [key, values[index]]));
    if (question.type === 'choice') {
        const top = Math.max(...values);
        return {
            type: 'choice',
            choice: keys[values.indexOf(top)],
            confidence: choiceConfidence(top, values.length),
            probabilities,
        };
    }
    return {
        type: 'score',
        score: round(values.reduce((sum, value, level) => sum + value * level, 0)),
        confidence: scoreConfidence(values),
        legend: Object.fromEntries((question.criteria as unknown[]).map((level, index) => [String(index), asText(level)])),
        probabilities,
    };
}

// ── Upstream call ──────────────────────────────────────────────

async function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(header: string | null, attempt: number): number {
    const seconds = header ? Number(header) : NaN;
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 10_000);
    return Math.min(1000 * 2 ** attempt, 8000);
}

async function errorDetail(response: Response): Promise<string> {
    const body: unknown = await response.json().catch(() => null);
    const message = isRecord(body) && isRecord(body.error) ? body.error.message : undefined;
    return typeof message === 'string' ? `: ${message.slice(0, 500)}` : '';
}

export async function evaluateGraysonJudgment(
    apiKey: string,
    request: JudgmentRequest,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
): Promise<{ model: string; answers: Record<string, unknown>; usage: { input_tokens: number; output_tokens: number } }> {
    checkLimits(request);
    // Muken only takes identifier-like question names and ours are free-form,
    // so send q0, q1… and put the caller's ids back on the answers.
    const questions = Object.entries(request.questions);
    const body = JSON.stringify({
        model: request.model ?? DEFAULT_GRAYSON_MODEL,
        state: request.state,
        questions: Object.fromEntries(questions.map(([id, question], index) => [`q${index}`, toMukenQuestion(id, question)])),
    });

    let lastError = new JudgmentUpstreamError('Muken request failed');
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), opts?.timeoutMs ?? 60_000);
        const onAbort = () => controller.abort();
        opts?.signal?.addEventListener('abort', onAbort, { once: true });
        let delayMs = Math.min(500 * 2 ** attempt, 4000);
        try {
            const response = await safeProviderFetch(`${MUKEN_BASE_URL}/systemone`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body,
                signal: controller.signal,
            });

            if (response.ok) {
                const payload: unknown = await response.json();
                if (!isRecord(payload) || !isRecord(payload.answers)) {
                    throw new JudgmentUpstreamError('Muken returned no answers object');
                }
                const received = payload.answers;
                const inputTokens = isRecord(payload.usage) ? Number(payload.usage.input_tokens) : NaN;
                return {
                    model: typeof payload.model === 'string' ? payload.model : (request.model ?? DEFAULT_GRAYSON_MODEL),
                    answers: Object.fromEntries(questions.map(([id, question], index) => [id, toAnswer(id, question, received[`q${index}`])])),
                    usage: {
                        // Never bill a judged request as zero tokens.
                        input_tokens: inputTokens > 0 ? inputTokens : estimateTokens(request.state) + estimateTokens(request.questions),
                        output_tokens: 0,
                    },
                };
            }

            const detail = await errorDetail(response);
            if (response.status === 429) {
                lastError = new JudgmentUpstreamError('Muken rate limit exceeded', 429, 'rate_limited');
            } else if (response.status === 503) {
                lastError = new JudgmentUpstreamError(`Muken is busy or starting up${detail}`);
            } else if (response.status === 401 || response.status === 403) {
                throw new JudgmentUpstreamError(
                    `Muken rejected the API key (${response.status}). Check MUKEN_API_KEY or the project's muken key.`,
                    502,
                    'provider_auth',
                );
            } else if (response.status === 400 || response.status === 413) {
                throw new JudgmentUpstreamError(`Muken rejected the request${detail}`, 502, 'provider_validation');
            } else {
                throw new JudgmentUpstreamError(`Muken request failed (${response.status})${detail}`);
            }
            delayMs = retryDelayMs(response.headers.get('retry-after'), attempt);
        } catch (error) {
            if (error instanceof JudgmentUpstreamError) throw error;
            if (opts?.signal?.aborted) throw new JudgmentUpstreamError('Judgment request aborted');
            lastError = new JudgmentUpstreamError(error instanceof Error ? error.message : 'Muken request failed');
        } finally {
            clearTimeout(timer);
            opts?.signal?.removeEventListener('abort', onAbort);
        }
        if (attempt < MAX_ATTEMPTS - 1) await sleep(delayMs);
    }
    throw lastError;
}

// ── Billing ────────────────────────────────────────────────────
// Input tokens only. The launch rate and the list rate it switches to live in
// the `muken:grayson-1` model_pricing row.

export async function priceGraysonJudgment(model: string, inputTokens: number): Promise<number> {
    const pricing = await getPricingFromDB(MUKEN_PROVIDER, model);
    return (Math.max(0, inputTokens) * pricing.inputPer1KTokens) / 1000;
}
