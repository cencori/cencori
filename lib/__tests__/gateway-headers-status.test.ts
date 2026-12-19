// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NextResponse } from 'next/server';
import { addGatewayHeaders } from '@/lib/gateway-middleware';

describe('addGatewayHeaders status', () => {
    it('sends 502/504 as 503 with the body and original status kept', async () => {
        for (const status of [502, 504]) {
            const res = addGatewayHeaders(NextResponse.json({ error: { message: 'model failed' } }, { status }), { requestId: 'r1' });
            expect(res.status).toBe(503);
            expect(res.headers.get('X-Cencori-Upstream-Status')).toBe(String(status));
            expect(res.headers.get('X-Request-Id')).toBe('r1');
            expect(res.headers.get('content-type')).toContain('application/json');
            expect(await res.json()).toEqual({ error: { message: 'model failed' } });
        }
    });
    it('leaves other statuses alone', () => {
        for (const status of [200, 400, 404, 500, 503]) {
            const res = addGatewayHeaders(NextResponse.json({}, { status }), { requestId: 'r' });
            expect(res.status).toBe(status);
            expect(res.headers.get('X-Cencori-Upstream-Status')).toBeNull();
        }
    });
});
