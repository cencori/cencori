/**
 * Cencori Observe: traces of your AI app in Cencori → Observability, from one import.
 *
 * @example Node (CommonJS, or `node --import cencori/observe app.js`):
 *   import 'cencori/observe';            // first line; reads CENCORI_API_KEY
 *
 * @example Next.js and other bundled or ESM apps: hand it the clients you use
 *   import OpenAI from 'openai';
 *   import { observe } from 'cencori/observe';
 *   observe({ openai: OpenAI });
 *
 * Model calls through the OpenAI and Anthropic SDKs are recorded with their prompts, responses,
 * tokens and timing; LangChain's chains and tools too when
 * @arizeai/openinference-instrumentation-langchain is installed. Everything is sent as
 * OpenTelemetry to Cencori's /v1/traces with your Cencori key, and nothing else is needed.
 */

import { context, trace as otelTrace, SpanStatusCode, type Context, type Span } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BasicTracerProvider, BatchSpanProcessor, type ReadableSpan, type SpanProcessor, type Span as SdkSpan } from '@opentelemetry/sdk-trace-base';
import { createRequire } from 'node:module';
import path from 'node:path';
import { CencoriSpanExporter, type CencoriExporterOptions } from './exporter';

export { CencoriSpanExporter, toOtlpJson } from './exporter';
export type { CencoriExporterOptions } from './exporter';

export interface ObserveOptions extends CencoriExporterOptions {
    /** Shown on every trace. Defaults to CENCORI_SERVICE_NAME, OTEL_SERVICE_NAME or your package name. */
    serviceName?: string;
    /**
     * Record prompts and responses (default true; CENCORI_OBSERVE_CONTENT=false turns it off).
     * Off, Cencori still gets the model, tokens, timing and errors of each call.
     */
    captureContent?: boolean;
    /** The OpenAI client class (or a client): needed in bundled and ESM apps, harmless elsewhere. */
    openai?: unknown;
    /** The Anthropic client class (or a client): needed in bundled and ESM apps. */
    anthropic?: unknown;
    /** `import * as CallbackManagerModule from '@langchain/core/callbacks/manager'`, for LangChain in bundled and ESM apps. */
    langchain?: unknown;
}

/** Who and what a stretch of work is for, put on every span started inside it. */
export interface ObserveContext {
    userId?: string;
    sessionId?: string;
    tags?: string[];
    metadata?: Record<string, string | number | boolean>;
}

type Instrumentation = { setTracerProvider(provider: BasicTracerProvider): void; manuallyInstrument(module: unknown): void };

interface State {
    provider: BasicTracerProvider;
    exporter: CencoriSpanExporter;
    instrumentations: { openai: Instrumentation | null; anthropic: Instrumentation | null; langchain: Instrumentation | null };
    ownsGlobal: boolean;
}

// One state per process, even when both the CommonJS and ESM builds of this module are loaded.
const STATE_KEY = Symbol.for('cencori.observe.state');
const CONTEXT_KEY = Symbol.for('cencori.observe.context');
const globals = globalThis as unknown as Record<symbol, State | undefined>;

function serviceName(options: ObserveOptions): string {
    return options.serviceName
        ?? process.env.CENCORI_SERVICE_NAME
        ?? process.env.OTEL_SERVICE_NAME
        ?? process.env.npm_package_name
        ?? 'app';
}

/** Puts withContext's values (user, session, tags, metadata) on every span as it starts. */
class ContextSpanProcessor implements SpanProcessor {
    onStart(span: SdkSpan, parent: Context): void {
        const values = parent.getValue(CONTEXT_KEY) as ObserveContext | undefined;
        if (!values) return;
        if (values.userId) span.setAttribute('user.id', values.userId);
        if (values.sessionId) span.setAttribute('session.id', values.sessionId);
        if (values.tags?.length) span.setAttribute('tag.tags', values.tags);
        if (values.metadata && Object.keys(values.metadata).length) span.setAttribute('metadata', JSON.stringify(values.metadata));
    }
    onEnd(_span: ReadableSpan): void {}
    async forceFlush(): Promise<void> {}
    async shutdown(): Promise<void> {}
}

// Resolves from this file, so the instrumentations installed with cencori are found wherever npm put them.
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore import.meta exists in the ESM build; the CommonJS build has __filename
const localRequire = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
const appRequire = () => createRequire(path.join(process.cwd(), 'noop.js'));

/**
 * An instrumentation, or null when it cannot load. They are loaded here rather than imported:
 * OpenAI's requires the `openai` package as it loads, and must not break an app that doesn't use it.
 * LangChain's is not a dependency of cencori, so it is looked for in the app too.
 */
function loadInstrumentation(pkg: string, exportName: string, captureContent: boolean): Instrumentation | null {
    for (const load of [() => localRequire(pkg), () => appRequire()(pkg)]) {
        try {
            const Instrumentation = (load() as Record<string, new (config: unknown) => Instrumentation>)[exportName];
            if (Instrumentation) return new Instrumentation({ traceConfig: contentConfig(captureContent) });
        } catch {
            // Not installed, or its client library isn't: try the next place, then go without.
        }
    }
    return null;
}

const exporterOptions = ({ apiKey, baseUrl, debug, serviceName, captureContent }: ObserveOptions): CencoriExporterOptions =>
    ({ apiKey, baseUrl, debug, serviceName, captureContent });

const contentConfig = (captureContent: boolean) =>
    captureContent ? undefined : { hideInputs: true, hideOutputs: true, hideInputMessages: true, hideOutputMessages: true };

/** A client class from a class or an instance of it. */
const clientClass = (value: unknown) =>
    typeof value === 'function' ? value : value && typeof value === 'object' ? (value as object).constructor : undefined;

function start(options: ObserveOptions): State | null {
    if (typeof window !== 'undefined') return null; // a browser: keys and model calls belong on the server
    const existing = globals[STATE_KEY];
    if (existing) return existing;

    const exporter = new CencoriSpanExporter(exporterOptions(options));
    const provider = new BasicTracerProvider({
        resource: resourceFromAttributes({ 'service.name': serviceName(options), 'telemetry.sdk.name': 'cencori-observe' }),
        spanProcessors: [new ContextSpanProcessor(), new BatchSpanProcessor(exporter)],
    });
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    const ownsGlobal = otelTrace.setGlobalTracerProvider(provider);
    if (!ownsGlobal) {
        console.warn(
            '[cencori] observe: another OpenTelemetry setup is already running. AI calls are still sent to Cencori; '
            + 'to send your other spans too, add `new BatchSpanProcessor(new CencoriSpanExporter())` to that setup.',
        );
    }

    const captureContent = options.captureContent ?? !/^(0|false|off)$/i.test(process.env.CENCORI_OBSERVE_CONTENT ?? '');
    // Bound to Cencori's provider, not the global one, so AI calls reach Cencori whatever else is set up.
    const instrumentations = {
        openai: loadInstrumentation('@arizeai/openinference-instrumentation-openai', 'OpenAIInstrumentation', captureContent),
        anthropic: loadInstrumentation('@arizeai/openinference-instrumentation-anthropic', 'AnthropicInstrumentation', captureContent),
        langchain: loadInstrumentation('@arizeai/openinference-instrumentation-langchain', 'LangChainInstrumentation', captureContent),
    };
    for (const instrumentation of Object.values(instrumentations)) instrumentation?.setTracerProvider(provider);

    // Send what is left when the process ends normally. Serverless functions should `await flush()`.
    process.once('beforeExit', () => { void provider.forceFlush(); });

    const state: State = { provider, exporter, instrumentations, ownsGlobal };
    globals[STATE_KEY] = state;
    return state;
}

/**
 * Start sending traces to Cencori (already done by importing this module), and instrument the
 * client classes you pass. Safe to call more than once. Returns false where it cannot run
 * (a browser, or CENCORI_OBSERVE=false).
 */
export function observe(options: ObserveOptions = {}): boolean {
    if (/^(0|false|off)$/i.test(process.env.CENCORI_OBSERVE ?? '')) return false;
    const state = start(options);
    if (!state) return false;
    // Importing this module already started it with defaults; options given now apply from the
    // next batch (key, URL, service name, and dropping content before it is sent).
    state.exporter.configure(exporterOptions(options));
    const openai = clientClass(options.openai);
    if (openai) state.instrumentations.openai?.manuallyInstrument({ OpenAI: openai });
    const anthropic = clientClass(options.anthropic);
    if (anthropic) state.instrumentations.anthropic?.manuallyInstrument(anthropic);
    if (options.langchain) {
        if (!state.instrumentations.langchain) {
            console.warn('[cencori] observe: install @arizeai/openinference-instrumentation-langchain to record LangChain chains and tools.');
        } else {
            state.instrumentations.langchain.manuallyInstrument(options.langchain);
        }
    }
    return true;
}

/** Run `fn` with a user, session, tags or metadata on every span inside it (model calls included). */
export function withContext<T>(values: ObserveContext, fn: () => T): T {
    const current = context.active().getValue(CONTEXT_KEY) as ObserveContext | undefined;
    const merged: ObserveContext = {
        ...current,
        ...values,
        tags: [...new Set([...(current?.tags ?? []), ...(values.tags ?? [])])],
        metadata: { ...current?.metadata, ...values.metadata },
    };
    return context.with(context.active().setValue(CONTEXT_KEY, merged), fn);
}

export type StepType = 'agent' | 'chain' | 'tool' | 'retriever' | 'llm' | 'embedding';

/**
 * Record a step of your own (an agent run, a tool, a pipeline stage) as a span, with the model
 * calls made inside it as its children. Errors are recorded and rethrown.
 *
 * @example
 *   const answer = await trace('answer-ticket', () => agent.run(ticket), { type: 'agent', input: ticket.text });
 */
export function trace<T>(name: string, fn: (span: Span) => T, options: { type?: StepType; input?: unknown } = {}): T {
    const tracer = (globals[STATE_KEY]?.provider ?? otelTrace.getTracerProvider()).getTracer('cencori');
    const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
    return tracer.startActiveSpan(name, {
        attributes: {
            'openinference.span.kind': (options.type ?? 'chain').toUpperCase(),
            ...(options.input !== undefined ? { 'input.value': text(options.input) } : {}),
        },
    }, (span) => {
        const fail = (error: unknown) => {
            span.recordException(error as Error);
            span.setStatus({ code: SpanStatusCode.ERROR, message: (error as Error)?.message });
            span.end();
            throw error;
        };
        const succeed = (result: unknown) => {
            if (result !== undefined) {
                try { span.setAttribute('output.value', text(result)); } catch { /* not serializable */ }
            }
            span.end();
        };
        try {
            const result = fn(span);
            if (result && typeof (result as { then?: unknown }).then === 'function') {
                return (result as unknown as Promise<unknown>).then((value) => { succeed(value); return value; }, fail) as T;
            }
            succeed(result);
            return result;
        } catch (error) {
            return fail(error);
        }
    });
}

/** Send every span recorded so far. Await it before a serverless function returns. */
export async function flush(): Promise<void> {
    await globals[STATE_KEY]?.provider.forceFlush();
}

/** Flush and stop sending traces. */
export async function shutdown(): Promise<void> {
    const state = globals[STATE_KEY];
    if (!state) return;
    await state.provider.shutdown();
    globals[STATE_KEY] = undefined;
}

// Importing this module starts it: `import 'cencori/observe'` is the whole setup.
observe();
