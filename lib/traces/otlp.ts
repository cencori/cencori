/**
 * OTLP trace requests (OpenTelemetry's export format) read into one plain shape, from either of
 * its two encodings: protobuf (most exporters' default) and JSON.
 *
 * The protobuf reader is hand-written for the few messages a trace export uses
 * (opentelemetry/proto/collector/trace/v1 and the trace, resource and common messages it nests),
 * rather than a generated codec and a runtime dependency. Unknown fields are skipped, as protobuf
 * requires, so a newer exporter's additions are ignored instead of failing the request.
 */

export type AttrValue = string | number | boolean | null | AttrValue[] | { [key: string]: AttrValue };
export type Attributes = Record<string, AttrValue>;

export interface OtlpSpan {
    /** 32 lowercase hex characters. */
    traceId: string;
    /** 16 lowercase hex characters. */
    spanId: string;
    parentSpanId: string | null;
    name: string;
    /** 0 unspecified, 1 internal, 2 server, 3 client, 4 producer, 5 consumer. */
    kind: number;
    /** Nanoseconds since the epoch, as a decimal string (past 2^53). */
    startTimeUnixNano: string;
    endTimeUnixNano: string;
    attributes: Attributes;
    events: Array<{ name: string; timeUnixNano: string; attributes: Attributes }>;
    /** 0 unset, 1 ok, 2 error. */
    status: { code: number; message: string | null };
    resource: Attributes;
    scope: { name: string | null; version: string | null };
}

export class OtlpDecodeError extends Error {}

// ── protobuf ────────────────────────────────────────────────────────────────

const utf8 = new TextDecoder('utf-8', { fatal: false });

class Reader {
    pos = 0;
    constructor(private readonly buf: Uint8Array, private readonly end = buf.length) {}

    get done() {
        return this.pos >= this.end;
    }

    varint(): bigint {
        let result = BigInt(0);
        let shift = BigInt(0);
        for (let i = 0; i < 10; i++) {
            if (this.pos >= this.end) throw new OtlpDecodeError('Truncated varint');
            const byte = this.buf[this.pos++];
            result |= BigInt(byte & 0x7f) << shift;
            if ((byte & 0x80) === 0) return result;
            shift += BigInt(7);
        }
        throw new OtlpDecodeError('Varint too long');
    }

    tag(): { field: number; wire: number } {
        const tag = Number(this.varint());
        return { field: tag >>> 3, wire: tag & 7 };
    }

    fixed64(): bigint {
        if (this.pos + 8 > this.end) throw new OtlpDecodeError('Truncated fixed64');
        const view = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8);
        this.pos += 8;
        return view.getBigUint64(0, true);
    }

    double(): number {
        if (this.pos + 8 > this.end) throw new OtlpDecodeError('Truncated double');
        const view = new DataView(this.buf.buffer, this.buf.byteOffset + this.pos, 8);
        this.pos += 8;
        return view.getFloat64(0, true);
    }

    bytes(): Uint8Array {
        const length = Number(this.varint());
        if (length < 0 || this.pos + length > this.end) throw new OtlpDecodeError('Truncated field');
        const out = this.buf.subarray(this.pos, this.pos + length);
        this.pos += length;
        return out;
    }

    string(): string {
        return utf8.decode(this.bytes());
    }

    /** A nested message: a reader over its bytes. */
    message(): Reader {
        const bytes = this.bytes();
        return new Reader(bytes);
    }

    skip(wire: number) {
        switch (wire) {
            case 0: this.varint(); return;
            case 1: this.pos += 8; break;
            case 2: this.bytes(); return;
            case 5: this.pos += 4; break;
            default: throw new OtlpDecodeError(`Unsupported wire type ${wire}`);
        }
        if (this.pos > this.end) throw new OtlpDecodeError('Truncated field');
    }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** An int64 as a number when it is exact, else its decimal string. */
function int64(value: bigint): number | string {
    const signed = BigInt.asIntN(64, value);
    return signed >= BigInt(Number.MIN_SAFE_INTEGER) && signed <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(signed) : signed.toString();
}

function readAnyValue(r: Reader): AttrValue {
    let value: AttrValue = null;
    while (!r.done) {
        const { field, wire } = r.tag();
        if (field === 1 && wire === 2) value = r.string();
        else if (field === 2 && wire === 0) value = r.varint() !== BigInt(0);
        else if (field === 3 && wire === 0) value = int64(r.varint());
        else if (field === 4 && wire === 1) value = r.double();
        else if (field === 5 && wire === 2) {
            const list: AttrValue[] = [];
            const inner = r.message();
            while (!inner.done) {
                const t = inner.tag();
                if (t.field === 1 && t.wire === 2) list.push(readAnyValue(inner.message()));
                else inner.skip(t.wire);
            }
            value = list;
        } else if (field === 6 && wire === 2) {
            value = readKeyValueList(r.message());
        } else if (field === 7 && wire === 2) {
            value = Buffer.from(r.bytes()).toString('base64');
        } else r.skip(wire);
    }
    return value;
}

function readKeyValue(r: Reader): [string, AttrValue] {
    let key = '';
    let value: AttrValue = null;
    while (!r.done) {
        const { field, wire } = r.tag();
        if (field === 1 && wire === 2) key = r.string();
        else if (field === 2 && wire === 2) value = readAnyValue(r.message());
        else r.skip(wire);
    }
    return [key, value];
}

/** KeyValueList, and any message whose field 1 is a repeated KeyValue. */
function readKeyValueList(r: Reader, attributeField = 1): Attributes {
    const out: Attributes = {};
    while (!r.done) {
        const { field, wire } = r.tag();
        if (field === attributeField && wire === 2) {
            const [key, value] = readKeyValue(r.message());
            if (key) out[key] = value;
        } else r.skip(wire);
    }
    return out;
}

function readScope(r: Reader): OtlpSpan['scope'] {
    const scope: OtlpSpan['scope'] = { name: null, version: null };
    while (!r.done) {
        const { field, wire } = r.tag();
        if (field === 1 && wire === 2) scope.name = r.string() || null;
        else if (field === 2 && wire === 2) scope.version = r.string() || null;
        else r.skip(wire);
    }
    return scope;
}

function readEvent(r: Reader): OtlpSpan['events'][number] {
    const event: OtlpSpan['events'][number] = { name: '', timeUnixNano: '0', attributes: {} };
    while (!r.done) {
        const { field, wire } = r.tag();
        if (field === 1 && wire === 1) event.timeUnixNano = r.fixed64().toString();
        else if (field === 2 && wire === 2) event.name = r.string();
        else if (field === 3 && wire === 2) {
            const [key, value] = readKeyValue(r.message());
            if (key) event.attributes[key] = value;
        } else r.skip(wire);
    }
    return event;
}

function readSpan(r: Reader, resource: Attributes, scope: OtlpSpan['scope']): OtlpSpan {
    const span: OtlpSpan = {
        traceId: '', spanId: '', parentSpanId: null, name: '', kind: 0,
        startTimeUnixNano: '0', endTimeUnixNano: '0', attributes: {}, events: [],
        status: { code: 0, message: null }, resource, scope,
    };
    while (!r.done) {
        const { field, wire } = r.tag();
        if (field === 1 && wire === 2) span.traceId = hex(r.bytes());
        else if (field === 2 && wire === 2) span.spanId = hex(r.bytes());
        else if (field === 4 && wire === 2) span.parentSpanId = hex(r.bytes()) || null;
        else if (field === 5 && wire === 2) span.name = r.string();
        else if (field === 6 && wire === 0) span.kind = Number(r.varint());
        else if (field === 7 && wire === 1) span.startTimeUnixNano = r.fixed64().toString();
        else if (field === 8 && wire === 1) span.endTimeUnixNano = r.fixed64().toString();
        else if (field === 9 && wire === 2) {
            const [key, value] = readKeyValue(r.message());
            if (key) span.attributes[key] = value;
        } else if (field === 11 && wire === 2) span.events.push(readEvent(r.message()));
        else if (field === 15 && wire === 2) {
            const s = r.message();
            while (!s.done) {
                const t = s.tag();
                if (t.field === 2 && t.wire === 2) span.status.message = s.string() || null;
                else if (t.field === 3 && t.wire === 0) span.status.code = Number(s.varint());
                else s.skip(t.wire);
            }
        } else r.skip(wire);
    }
    return span;
}

/** ExportTraceServiceRequest, protobuf-encoded. */
export function decodeOtlpProtobuf(body: Uint8Array): OtlpSpan[] {
    const spans: OtlpSpan[] = [];
    const root = new Reader(body);
    while (!root.done) {
        const { field, wire } = root.tag();
        if (field !== 1 || wire !== 2) { root.skip(wire); continue; }
        // ResourceSpans: resource (1), scope_spans (2). The resource may come after its spans.
        const rs = root.message();
        let resource: Attributes = {};
        const scopeSpans: Reader[] = [];
        while (!rs.done) {
            const t = rs.tag();
            if (t.field === 1 && t.wire === 2) resource = readKeyValueList(rs.message());
            else if (t.field === 2 && t.wire === 2) scopeSpans.push(rs.message());
            else rs.skip(t.wire);
        }
        for (const ss of scopeSpans) {
            let scope: OtlpSpan['scope'] = { name: null, version: null };
            const spanReaders: Reader[] = [];
            while (!ss.done) {
                const t = ss.tag();
                if (t.field === 1 && t.wire === 2) scope = readScope(ss.message());
                else if (t.field === 2 && t.wire === 2) spanReaders.push(ss.message());
                else ss.skip(t.wire);
            }
            for (const sr of spanReaders) spans.push(readSpan(sr, resource, scope));
        }
    }
    return spans;
}

// ── JSON ────────────────────────────────────────────────────────────────────
// OTLP/JSON: lowerCamelCase fields, ids as hex, 64-bit integers as strings or numbers, enums as
// integers. Some exporters also send ids as base64 and snake_case keys; both are accepted.

type Json = Record<string, unknown>;

const pick = (o: Json | undefined, camel: string, snake: string): unknown => o?.[camel] ?? o?.[snake];

function jsonId(value: unknown, bytes: number): string {
    if (typeof value !== 'string' || !value) return '';
    if (/^[0-9a-f]+$/i.test(value) && value.length === bytes * 2) return value.toLowerCase();
    const decoded = Buffer.from(value, 'base64');
    return decoded.length === bytes ? decoded.toString('hex') : value.toLowerCase();
}

function jsonNanos(value: unknown): string {
    if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value)).toString();
    if (typeof value === 'string' && /^\d+$/.test(value)) return value;
    return '0';
}

function jsonAnyValue(v: unknown): AttrValue {
    const o = v as Json | undefined;
    if (!o || typeof o !== 'object') return null;
    const str = pick(o, 'stringValue', 'string_value');
    if (str !== undefined) return String(str);
    const bool = pick(o, 'boolValue', 'bool_value');
    if (bool !== undefined) return Boolean(bool);
    const int = pick(o, 'intValue', 'int_value');
    if (int !== undefined) {
        const n = Number(int);
        return Number.isSafeInteger(n) ? n : String(int);
    }
    const dbl = pick(o, 'doubleValue', 'double_value');
    if (dbl !== undefined) return Number(dbl);
    const arr = pick(o, 'arrayValue', 'array_value') as Json | undefined;
    if (arr) return ((arr.values as unknown[]) ?? []).map(jsonAnyValue);
    const kv = pick(o, 'kvlistValue', 'kvlist_value') as Json | undefined;
    if (kv) return jsonAttributes(kv.values);
    const bytes = pick(o, 'bytesValue', 'bytes_value');
    if (bytes !== undefined) return String(bytes);
    return null;
}

function jsonAttributes(list: unknown): Attributes {
    const out: Attributes = {};
    if (!Array.isArray(list)) return out;
    for (const item of list as Json[]) {
        if (item && typeof item.key === 'string' && item.key) out[item.key] = jsonAnyValue(item.value);
    }
    return out;
}

/** ExportTraceServiceRequest, JSON-encoded. */
export function decodeOtlpJson(body: unknown): OtlpSpan[] {
    if (!body || typeof body !== 'object') throw new OtlpDecodeError('Expected a JSON object');
    const spans: OtlpSpan[] = [];
    const resourceSpans = pick(body as Json, 'resourceSpans', 'resource_spans');
    if (!Array.isArray(resourceSpans)) return spans;
    for (const rs of resourceSpans as Json[]) {
        const resource = jsonAttributes((rs?.resource as Json | undefined)?.attributes);
        const scopeSpans = pick(rs, 'scopeSpans', 'scope_spans');
        if (!Array.isArray(scopeSpans)) continue;
        for (const ss of scopeSpans as Json[]) {
            const s = ss?.scope as Json | undefined;
            const scope = { name: typeof s?.name === 'string' && s.name ? s.name : null, version: typeof s?.version === 'string' && s.version ? s.version : null };
            if (!Array.isArray(ss?.spans)) continue;
            for (const span of ss.spans as Json[]) {
                const status = (span.status ?? {}) as Json;
                const parent = jsonId(pick(span, 'parentSpanId', 'parent_span_id'), 8);
                spans.push({
                    traceId: jsonId(pick(span, 'traceId', 'trace_id'), 16),
                    spanId: jsonId(pick(span, 'spanId', 'span_id'), 8),
                    parentSpanId: parent || null,
                    name: typeof span.name === 'string' ? span.name : '',
                    kind: Number(span.kind ?? 0) || 0,
                    startTimeUnixNano: jsonNanos(pick(span, 'startTimeUnixNano', 'start_time_unix_nano')),
                    endTimeUnixNano: jsonNanos(pick(span, 'endTimeUnixNano', 'end_time_unix_nano')),
                    attributes: jsonAttributes(span.attributes),
                    events: Array.isArray(span.events)
                        ? (span.events as Json[]).map((e) => ({
                            name: typeof e.name === 'string' ? e.name : '',
                            timeUnixNano: jsonNanos(pick(e, 'timeUnixNano', 'time_unix_nano')),
                            attributes: jsonAttributes(e.attributes),
                        }))
                        : [],
                    status: { code: Number(status.code ?? 0) || 0, message: typeof status.message === 'string' && status.message ? status.message : null },
                    resource,
                    scope,
                });
            }
        }
    }
    return spans;
}
