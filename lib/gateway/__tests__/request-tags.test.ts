import { describe, expect, it } from 'vitest';
import { readRequestTags, requestTagMetadata } from '@/lib/gateway/request-tags';

const h = (entries: Record<string, string>) => new Headers(entries);

describe('readRequestTags', () => {
    it('reads every header', () => {
        expect(readRequestTags(h({
            'X-Cencori-User-Id': ' user_42 ',
            'X-Cencori-Trace-Id': 'chat:abc-123',
            'X-Cencori-Trace-Name': 'Refund question',
            'X-Cencori-Tags': 'Checkout, beta,checkout',
            'X-Cencori-Metadata': '{"plan":"pro","seats":3,"trial":false,"nested":{"x":1}}',
        }))).toEqual({
            endUserId: 'user_42',
            traceId: 'chat:abc-123',
            traceName: 'Refund question',
            tags: ['checkout', 'beta'],
            attributes: { plan: 'pro', seats: '3', trial: 'false' },
        });
    });

    it('is empty without headers', () => {
        expect(readRequestTags(h({}))).toEqual({});
    });

    it('drops what is malformed or too long instead of refusing', () => {
        expect(readRequestTags(h({
            'X-Cencori-Trace-Id': 'has spaces and <tags>',
            'X-Cencori-User-Id': 'u'.repeat(257),
            'X-Cencori-Metadata': 'not json',
            'X-Cencori-Tags': ',, ,' + 'x'.repeat(65),
        }))).toEqual({});
        expect(readRequestTags(h({ 'X-Cencori-Metadata': '["a"]' }))).toEqual({});
        expect(readRequestTags(h({ 'X-Cencori-Trace-Id': 't'.repeat(129) }))).toEqual({});
    });

    it('caps the number of tags', () => {
        const tags = Array.from({ length: 15 }, (_, i) => `t${i}`).join(',');
        expect(readRequestTags(h({ 'X-Cencori-Tags': tags })).tags).toHaveLength(10);
    });
});

describe('requestTagMetadata', () => {
    it('keeps only what was set', () => {
        expect(requestTagMetadata(undefined)).toEqual({});
        expect(requestTagMetadata({ endUserId: 'u', traceId: 't' })).toEqual({});
        expect(requestTagMetadata({ tags: ['a'], attributes: { k: 'v' }, traceName: 'n' }))
            .toEqual({ tags: ['a'], attributes: { k: 'v' }, trace_name: 'n' });
    });
});
