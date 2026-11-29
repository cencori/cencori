import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ProtobufTraceSerializer, JsonTraceSerializer } from '@opentelemetry/otlp-transformer';
import { SpanKind, SpanStatusCode, context, trace, type Attributes } from '@opentelemetry/api';

/**
 * Spans made with the real OpenTelemetry SDK and encoded by its own OTLP serializers: the bytes an
 * actual exporter sends, so the decoder is tested against them and not against itself.
 */
export function recordSpans(build: (tracer: ReturnType<BasicTracerProvider['getTracer']>) => void): ReadableSpan[] {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
        resource: resourceFromAttributes({ 'service.name': 'support-bot' }),
        spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    build(provider.getTracer('test-instrumentation', '1.2.3'));
    return exporter.getFinishedSpans();
}

export const toProtobuf = (spans: ReadableSpan[]) => ProtobufTraceSerializer.serializeRequest(spans) as Uint8Array;
export const toJson = (spans: ReadableSpan[]) => JSON.parse(new TextDecoder().decode(JsonTraceSerializer.serializeRequest(spans) as Uint8Array));

/** An agent that calls a model and then a tool, under one trace. */
export function agentRun(llmAttributes: Attributes, toolAttributes: Attributes = {}): ReadableSpan[] {
    return recordSpans((tracer) => {
        tracer.startActiveSpan('invoke_agent support', { kind: SpanKind.INTERNAL, attributes: { 'gen_ai.operation.name': 'invoke_agent', 'gen_ai.agent.name': 'support', 'user.id': 'user_42', 'session.id': 'chat_7' } }, (agent) => {
            const ctx = trace.setSpan(context.active(), agent);
            const llm = tracer.startSpan('chat gpt-4o-mini', { kind: SpanKind.CLIENT, attributes: llmAttributes }, ctx);
            llm.end();
            const tool = tracer.startSpan('execute_tool lookup_order', { attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': 'lookup_order', ...toolAttributes } }, ctx);
            tool.setStatus({ code: SpanStatusCode.ERROR, message: 'order not found' });
            tool.end();
            agent.end();
        });
    });
}
