/** @vitest-environment node */
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/rate-limit', () => ({
    checkCustomRateLimit: vi.fn(async () => ({ allowed: true, remaining: 1, reset: 0 })),
}));
vi.mock('@/lib/web/tinyfish', () => ({ searchTinyFish: vi.fn() }));

import { takeWebSearchSlot, TENSOR_USER_WEB_SEARCHES_PER_MINUTE, WEB_SEARCHES_PER_MINUTE } from '@/lib/web/live-search';
import { checkCustomRateLimit } from '@/lib/rate-limit';

describe('takeWebSearchSlot', () => {
    it('counts a project against its plan', async () => {
        const slot = await takeWebSearchSlot('p1', 'free');
        expect(checkCustomRateLimit).toHaveBeenLastCalledWith('web_search:p1', WEB_SEARCHES_PER_MINUTE.free, 60);
        expect(slot.limit).toBe(WEB_SEARCHES_PER_MINUTE.free);
    });

    it('counts each Tensor user on their own, not Tensor\'s whole project', async () => {
        const slot = await takeWebSearchSlot('tensor_project', 'enterprise', 'user_1');
        expect(checkCustomRateLimit).toHaveBeenLastCalledWith('web_search:tensor_project:tensor:user_1', TENSOR_USER_WEB_SEARCHES_PER_MINUTE, 60);
        expect(slot.limit).toBe(TENSOR_USER_WEB_SEARCHES_PER_MINUTE);
    });
});
