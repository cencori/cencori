/**
 * Judgment API: the decision models reached through Vercel AI Gateway, whoever makes them.
 *
 * Upstream: POST /v1/decisions. Docs: https://vercel.com/docs/ai-gateway/sdks-and-apis/openai-decisions
 * It asks the same three kinds of question under other names (`noul` is `predicate`) and answers in
 * lists, so this module only translates.
 */
import { ProviderError } from '@/lib/providers/errors';
import { vercelDecide } from '@/lib/providers/vercel-media';
import { vercelModel } from '@/lib/providers/vercel-models';
import { JudgmentRequestError, JudgmentUpstreamError, isRecord, type JudgmentQuestion, type JudgmentRequest } from './typesafe';

const asText = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
const described = (detail: unknown) => (detail == null || detail === '' ? {} : { description: asText(detail) });

function toDecision(id: string, question: JudgmentQuestion): Record<string, unknown> {
    const instructions = asText(question.instructions);
    if (question.type === 'choice') {
        const choices = Object.entries(question.criteria as Record<string, unknown>).map(([value, detail]) => ({ value, ...described(detail) }));
        return { type: 'choice', name: id, instructions, choices };
    }
    if (question.type === 'score') {
        return { type: 'score', name: id, instructions, levels: (question.criteria as unknown[]).map((level) => ({ label: asText(level) })) };
    }
    const rubric = isRecord(question.criteria)
        ? [['Yes', question.criteria.true], ['No', question.criteria.false]]
            .filter(([, detail]) => detail != null && detail !== '')
            .map(([label, detail]) => `${label}: ${asText(detail)}`)
        : [];
    return { type: 'predicate', name: id, instructions: [instructions, ...rubric].join('\n') };
}

function toAnswer(id: string, question: JudgmentQuestion, answer: Record<string, unknown> | undefined): Record<string, unknown> {
    if (answer?.type === 'refusal') throw new JudgmentUpstreamError(`The model declined to answer question '${id}'`);
    if (question.type === 'noul' && typeof answer?.probability === 'number') return { type: 'noul', noul: answer.probability };
    const probabilities = Array.isArray(answer?.probabilities)
        ? Object.fromEntries(answer.probabilities.filter(isRecord).map((item) => [String(item.value), item.probability]))
        : null;
    if (probabilities && question.type === 'choice' && typeof answer?.choice === 'string') {
        return { type: 'choice', choice: answer.choice, confidence: answer.confidence, probabilities };
    }
    if (probabilities && question.type === 'score' && typeof answer?.score === 'number') {
        const legend = Object.fromEntries((question.criteria as unknown[]).map((level, index) => [String(index), asText(level)]));
        return { type: 'score', score: answer.score, confidence: answer.confidence, legend, probabilities };
    }
    throw new JudgmentUpstreamError(`The model returned no usable answer for question '${id}'`);
}

export async function evaluateVercelJudgment(
    request: JudgmentRequest,
    opts: { projectId: string; signal?: AbortSignal; timeoutMs?: number },
) {
    const model = vercelModel(request.model ?? '');
    if (model?.kind !== 'judgment') throw new JudgmentRequestError('unknown_model', `Unknown judgment model '${request.model}'`, 404);
    const questions = Object.entries(request.questions);
    try {
        const { answers, inputTokens, outputTokens, costUsd } = await vercelDecide(model, {
            input: asText(request.state),
            questions: questions.map(([id, question]) => toDecision(id, question)),
        }, opts);
        return {
            model: model.id,
            answers: Object.fromEntries(questions.map(([id, question], index) => [id, toAnswer(id, question, answers[index])])),
            usage: { input_tokens: inputTokens, output_tokens: outputTokens },
            costUsd,
        };
    } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        if (error.status === 400 || error.status === 422) throw new JudgmentRequestError('invalid_request', error.message);
        throw new JudgmentUpstreamError(error.message, error.status === 429 ? 429 : 502, error.status === 429 ? 'rate_limited' : 'upstream_error');
    }
}
