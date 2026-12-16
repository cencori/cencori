import { afterEach, describe, expect, it, vi } from 'vitest';
import { geminiCallId, geminiCallSignature, geminiToolCalls, SKIP_THOUGHT_SIGNATURE, toGeminiSchema, toGeminiToolConfig, toGeminiTools } from '../gemini-tools';
import { GeminiProvider } from '../gemini';
import { toGeminiContents, toGeminiMessages } from '../utils';

describe('Gemini function calling', () => {
    it('reduces JSON Schema to what Gemini accepts', () => {
        const schema = toGeminiSchema({
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            additionalProperties: false,
            properties: {
                query: { type: 'string', description: 'Search text', minLength: 1 },
                limit: { type: ['integer', 'null'], default: 10 },
                state: { anyOf: [{ type: 'string', enum: ['open', 'closed'] }, { type: 'null' }] },
                labels: { type: 'array', items: { type: 'string' } },
                filters: { type: 'object', additionalProperties: true },
                when: { type: 'string', format: 'uri' },
            },
            required: ['query', 'missing'],
        });
        expect(schema).toEqual({
            type: 'object',
            properties: {
                query: { type: 'string', description: 'Search text' },
                limit: { type: 'integer', nullable: true },
                state: { type: 'string', enum: ['open', 'closed'], format: 'enum', nullable: true },
                labels: { type: 'array', items: { type: 'string' } },
                filters: { type: 'string', description: '(a JSON object)' },
                when: { type: 'string' },
            },
            required: ['query'],
        });
    });

    it('declares tools, leaving out parameters for tools without inputs', () => {
        const tools = toGeminiTools([
            { type: 'function', function: { name: 'search', description: 'Search', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } } },
            { type: 'function', function: { name: 'list_teams', description: 'List teams', parameters: { type: 'object', properties: {} } } },
        ] as never);
        expect(tools).toEqual([{ functionDeclarations: [
            { name: 'search', description: 'Search', parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] } },
            { name: 'list_teams', description: 'List teams' },
        ] }]);
        expect(toGeminiTools([])).toBeUndefined();
        expect(toGeminiToolConfig('required', true)).toEqual({ functionCallingConfig: { mode: 'ANY' } });
        expect(toGeminiToolConfig({ type: 'function', function: { name: 'search' } }, true)).toEqual({ functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['search'] } });
        expect(toGeminiToolConfig('auto', true)).toBeUndefined();
    });

    it('carries thought signatures through the call id', () => {
        const [call] = geminiToolCalls([{ text: 'Looking it up' }, { functionCall: { name: 'search', args: { q: 'x' } }, thoughtSignature: 'c2lnMTIz' }]);
        expect(call.function).toEqual({ name: 'search', arguments: '{"q":"x"}' });
        expect(geminiCallSignature(call.id)).toBe('c2lnMTIz');
        expect(geminiCallSignature(geminiCallId())).toBeUndefined();
        expect(geminiCallSignature('call_openai_123')).toBeUndefined();
    });

    it('rebuilds tool turns: calls with signatures, then one user turn of results', () => {
        const id1 = geminiCallId('sigA');
        const id2 = geminiCallId();
        const { history, prompt } = toGeminiMessages([
            { role: 'system', content: 'Be brief.' },
            { role: 'user', content: 'Find bugs' },
            { role: 'assistant', content: '', tool_calls: [
                { id: id1, type: 'function', function: { name: 'search', arguments: '{"q":"bug"}' } },
                { id: id2, type: 'function', function: { name: 'count', arguments: '{}' } },
            ] },
            { role: 'tool', content: '2 issues', toolCallId: id1 },
            { role: 'tool', content: '7', toolCallId: id2 },
        ]);
        expect(history.map((m) => m.role)).toEqual(['user', 'user', 'model']);
        expect(history[2].parts).toEqual([
            { functionCall: { name: 'search', args: { q: 'bug' } }, thoughtSignature: 'sigA' },
            { functionCall: { name: 'count', args: {} } },
        ]);
        expect(prompt).toEqual([
            { functionResponse: { name: 'search', response: { content: '2 issues' } } },
            { functionResponse: { name: 'count', response: { content: '7' } } },
        ]);
    });

    it('gives a step whose first call has no signature the placeholder Gemini accepts', () => {
        // A call another model made before the switch to Gemini, or one whose id lost its signature.
        const { history } = toGeminiMessages([
            { role: 'user', content: 'Summarise this repo' },
            { role: 'assistant', content: '', tool_calls: [
                { id: 'call_openai_1', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"ls"}' } },
                { id: 'call_openai_2', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"pwd"}' } },
            ] },
            { role: 'tool', content: 'README.md', toolCallId: 'call_openai_1' },
            { role: 'tool', content: '/repo', toolCallId: 'call_openai_2' },
            { role: 'user', content: 'Go on' },
        ]);
        expect(history[1].parts).toEqual([
            { functionCall: { name: 'exec_command', args: { cmd: 'ls' } }, thoughtSignature: SKIP_THOUGHT_SIGNATURE },
            { functionCall: { name: 'exec_command', args: { cmd: 'pwd' } } },
        ]);
    });

    it('leaves conversations without tools exactly as before', () => {
        expect(toGeminiMessages([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'Bye' }])).toEqual({
            history: [{ role: 'user', parts: [{ text: 'Hi' }] }, { role: 'model', parts: [{ text: 'Hello' }] }],
            prompt: 'Bye',
        });
    });
});

// Gemini 4 (Hydrogen, Neon) answers a `function` turn with
// "400 Bad Request: Role 'function' is not supported. Please use a valid role: user, model."
describe('Gemini tool results go back as user turns', () => {
    const id1 = geminiCallId('sigA');
    const id2 = geminiCallId();
    const toolLoop = [
        { role: 'user' as const, content: 'Find bugs' },
        { role: 'assistant' as const, content: '', tool_calls: [
            { id: id1, type: 'function' as const, function: { name: 'search', arguments: '{"q":"bug"}' } },
            { id: id2, type: 'function' as const, function: { name: 'count', arguments: '{}' } },
        ] },
        { role: 'tool' as const, content: '2 issues', toolCallId: id1 },
        { role: 'tool' as const, content: '7', toolCallId: id2 },
    ];

    afterEach(() => vi.unstubAllGlobals());

    it('puts parallel results in one user turn, apart from the user message after it', () => {
        const contents = toGeminiContents([...toolLoop, { role: 'assistant', content: 'Found 2.' }, { role: 'user', content: 'Go on' }]);
        expect(contents.map((m) => m.role)).toEqual(['user', 'model', 'user', 'model', 'user']);
        expect(contents[2].parts).toEqual([
            { functionResponse: { name: 'search', response: { content: '2 issues' } } },
            { functionResponse: { name: 'count', response: { content: '7' } } },
        ]);
        expect(contents[4].parts).toEqual([{ text: 'Go on' }]);
    });

    it('keeps a user message that follows results directly in a turn of its own', () => {
        const contents = toGeminiContents([...toolLoop, { role: 'user', content: 'Go on' }]);
        expect(contents.map((m) => m.role)).toEqual(['user', 'model', 'user', 'user']);
        expect(contents[2].parts).toHaveLength(2);
        expect(contents[3].parts).toEqual([{ text: 'Go on' }]);
    });

    it('sends only user and model roles on the wire, results last or in history', async () => {
        const bodies: Array<{ contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> }> = [];
        vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: { body: string }) => {
            bodies.push(JSON.parse(init.body));
            return new Response('data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]}}]}\r\n\r\n', {
                status: 200,
                headers: { 'content-type': 'text/event-stream' },
            });
        }));
        const provider = new GeminiProvider('test-key');
        const run = async (messages: unknown) => {
            for await (const chunk of provider.stream({ model: 'gemini-4-hydrogen', messages } as never)) void chunk;
        };
        await run(toolLoop);
        await run([...toolLoop, { role: 'assistant', content: 'Found 2.' }, { role: 'user', content: 'Go on' }]);

        expect(bodies).toHaveLength(2);
        expect(bodies[0].contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(bodies[1].contents.map((c) => c.role)).toEqual(['user', 'model', 'user', 'model', 'user']);
        for (const body of bodies) {
            expect(Object.keys(body.contents[2].parts[0])).toEqual(['functionResponse']);
            // The signature still rides on the call it belongs to.
            expect(body.contents[1].parts[0]).toMatchObject({ functionCall: { name: 'search' }, thoughtSignature: 'sigA' });
        }
    });
});
