import { context, type AttributeValue, type Attributes, type HrTime } from '@opentelemetry/api';
import { ExportResultCode, suppressTracing, type ExportResult } from '@opentelemetry/core';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';
import { gzipSync } from 'node:zlib';

/**
 * Sends spans to Cencori (POST /api/v1/traces) as OTLP/JSON, authenticated with the project's
 * Cencori key. Written here rather than taken from OpenTelemetry's exporters, which bring a
 * protobuf runtime and add tens of megabytes to every install.
 *
 * The key is read when a batch is sent, not when the exporter is made: `cencori/observe` is
 * imported first thing, often before a .env file has been loaded.
 */

export interface CencoriExporterOptions {
    /** Defaults to CENCORI_API_KEY. */
    apiKey?: string;
    /** Defaults to CENCORI_BASE_URL, then https://cencori.com. */
    baseUrl?: string;
    /** Print what happens to each batch. Also CENCORI_OBSERVE_DEBUG=1. */
    debug?: boolean;
    /** Replaces the resource's service.name on everything sent. */
    serviceName?: string;
    /** false: drop prompts, replies and tool arguments before they leave the app. Also CENCORI_OBSERVE_CONTENT=false. */
    captureContent?: boolean;
}

/**
 * Attributes and events that carry what was said: prompts, replies, tool arguments and results,
 * as each instrumentation library names them. Removed when content capture is off.
 */
const CONTENT_ATTRIBUTE = /^(gen_ai\.(prompt|completion)\.\d+\.|gen_ai\.(input|output)\.messages$|gen_ai\.tool\.call\.(arguments|result)$|gen_ai\.system_instructions$|llm\.(input|output)_messages\.|llm\.prompts?\b|llm\.prompt_template\.|input\.value$|output\.value$|ai\.prompt|ai\.response\.(text|object|toolCalls|reasoning)|ai\.toolCall\.(args|input|result|output)$|traceloop\.entity\.(input|output)$)/;
const CONTENT_EVENT = /^gen_ai\.(system|user|assistant|tool)\.message$|^gen_ai\.choice$/;

const DEFAULT_BASE_URL = 'https://cencori.com';
const TIMEOUT_MS = 10_000;
const MAX_RETRY_WAIT_MS = 10_000;

type AnyValue =
    | { stringValue: string }
    | { boolValue: boolean }
    | { intValue: string }
    | { doubleValue: number }
    | { arrayValue: { values: AnyValue[] } }
    | Record<string, never>;

function anyValue(value: AttributeValue | null | undefined): AnyValue {
    if (value === null || value === undefined) return {};
    if (typeof value === 'string') return { stringValue: value };
    if (typeof value === 'boolean') return { boolValue: value };
    if (typeof value === 'number') return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
    if (Array.isArray(value)) return { arrayValue: { values: (value as Array<string | number | boolean | null | undefined>).map(anyValue) } };
    return {};
}

const keyValues = (attributes: Attributes | undefined, dropContent = false) =>
    Object.entries(attributes ?? {})
        .filter(([key]) => !dropContent || !CONTENT_ATTRIBUTE.test(key))
        .map(([key, value]) => ({ key, value: anyValue(value) }));

const nanos = (time: HrTime) => (BigInt(time[0]) * BigInt(1_000_000_000) + BigInt(time[1])).toString();

/** ReadableSpans as an OTLP/JSON ExportTraceServiceRequest, grouped by resource and scope. */
export function toOtlpJson(spans: ReadableSpan[], options: { serviceName?: string; captureContent?: boolean } = {}) {
    const dropContent = options.captureContent === false;
    const resourceAttributes = (attributes: Attributes) =>
        keyValues(options.serviceName ? { ...attributes, 'service.name': options.serviceName } : attributes);
    const byResource = new Map<ReadableSpan['resource'], Map<string, ReadableSpan[]>>();
    for (const span of spans) {
        const scopes = byResource.get(span.resource) ?? new Map<string, ReadableSpan[]>();
        const scope = `${span.instrumentationScope.name}\u0000${span.instrumentationScope.version ?? ''}`;
        scopes.set(scope, [...(scopes.get(scope) ?? []), span]);
        byResource.set(span.resource, scopes);
    }
    return {
        resourceSpans: [...byResource.entries()].map(([resource, scopes]) => ({
            resource: { attributes: resourceAttributes(resource.attributes) },
            scopeSpans: [...scopes.values()].map((list) => ({
                scope: { name: list[0].instrumentationScope.name, version: list[0].instrumentationScope.version },
                spans: list.map((span) => ({
                    traceId: span.spanContext().traceId,
                    spanId: span.spanContext().spanId,
                    parentSpanId: span.parentSpanContext?.spanId,
                    name: span.name,
                    kind: span.kind + 1, // the API's SpanKind starts at INTERNAL = 0; OTLP's at UNSPECIFIED = 0
                    startTimeUnixNano: nanos(span.startTime),
                    endTimeUnixNano: nanos(span.endTime),
                    attributes: keyValues(span.attributes, dropContent),
                    events: span.events
                        .filter((event) => !dropContent || !CONTENT_EVENT.test(event.name))
                        .map((event) => ({ name: event.name, timeUnixNano: nanos(event.time), attributes: keyValues(event.attributes, dropContent) })),
                    status: { code: span.status.code, ...(span.status.message ? { message: span.status.message } : {}) },
                })),
            })),
        })),
    };
}

export class CencoriSpanExporter implements SpanExporter {
    private warnedNoKey = false;
    private stopped = false;
    private readonly pending = new Set<Promise<void>>();

    private options: CencoriExporterOptions;

    constructor(options: CencoriExporterOptions = {}) {
        this.options = { ...options };
    }

    /** Change options for batches sent from now on (observe() called after the import started it). */
    configure(options: CencoriExporterOptions): void {
        for (const [key, value] of Object.entries(options)) {
            if (value !== undefined) (this.options as Record<string, unknown>)[key] = value;
        }
    }

    private get captureContent() {
        return this.options.captureContent ?? !/^(0|false|off)$/i.test(process.env.CENCORI_OBSERVE_CONTENT ?? '');
    }

    private get debug() {
        return this.options.debug || process.env.CENCORI_OBSERVE_DEBUG === '1';
    }

    export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
        if (this.stopped) return done({ code: ExportResultCode.FAILED, error: new Error('Exporter is shut down') });
        const sending = this.send(spans).then(done, (error: Error) => done({ code: ExportResultCode.FAILED, error }));
        this.pending.add(sending);
        void sending.finally(() => this.pending.delete(sending));
    }

    private async send(spans: ReadableSpan[]): Promise<ExportResult> {
        const apiKey = this.options.apiKey || process.env.CENCORI_API_KEY;
        if (!apiKey) {
            if (!this.warnedNoKey) {
                this.warnedNoKey = true;
                console.warn('[cencori] observe: CENCORI_API_KEY is not set, so traces are not being sent to Cencori.');
            }
            return { code: ExportResultCode.FAILED, error: new Error('CENCORI_API_KEY is not set') };
        }
        const base = (this.options.baseUrl || process.env.CENCORI_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
        const json = JSON.stringify(toOtlpJson(spans, {
            serviceName: this.options.serviceName,
            captureContent: this.captureContent,
        }));
        const compressed = json.length > 1024;
        const body = compressed ? gzipSync(json) : json;

        for (let attempt = 0; attempt < 2; attempt++) {
            let wait = 1000;
            try {
                // Never trace our own export: another instrumentation of fetch would loop on it.
                const res = await context.with(suppressTracing(context.active()), () => fetch(`${base}/api/v1/traces`, {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${apiKey}`,
                        'Content-Type': 'application/json',
                        ...(compressed ? { 'Content-Encoding': 'gzip' } : {}),
                    },
                    body,
                    signal: AbortSignal.timeout(TIMEOUT_MS),
                }));
                if (res.ok) {
                    const reply = await res.json().catch(() => ({})) as { partialSuccess?: { rejectedSpans?: string; errorMessage?: string } };
                    if (this.debug) console.info(`[cencori] observe: sent ${spans.length} span(s)${reply.partialSuccess?.rejectedSpans ? `, ${reply.partialSuccess.rejectedSpans} rejected: ${reply.partialSuccess.errorMessage}` : ''}`);
                    return { code: ExportResultCode.SUCCESS };
                }
                const text = await res.text().catch(() => '');
                // Only a rate limit or Cencori's own failure is worth sending again.
                if (res.status !== 429 && res.status < 500) {
                    console.warn(`[cencori] observe: Cencori refused ${spans.length} span(s) (${res.status}): ${text.slice(0, 200)}`);
                    return { code: ExportResultCode.FAILED, error: new Error(`HTTP ${res.status}`) };
                }
                const retryAfter = Number(res.headers.get('retry-after'));
                if (Number.isFinite(retryAfter) && retryAfter > 0) wait = Math.min(retryAfter * 1000, MAX_RETRY_WAIT_MS);
                if (this.debug) console.info(`[cencori] observe: Cencori answered ${res.status}; ${attempt === 0 ? 'retrying' : 'dropping the batch'}`);
            } catch (error) {
                if (this.debug) console.info(`[cencori] observe: sending failed (${(error as Error).message}); ${attempt === 0 ? 'retrying' : 'dropping the batch'}`);
            }
            if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, wait));
        }
        return { code: ExportResultCode.FAILED, error: new Error('Cencori could not be reached') };
    }

    async forceFlush(): Promise<void> {
        await Promise.all([...this.pending]);
    }

    async shutdown(): Promise<void> {
        this.stopped = true;
        await this.forceFlush();
    }
}
