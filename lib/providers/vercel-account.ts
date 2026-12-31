/**
 * Vercel refusing Cencori's own account: its key, its balance, its spending limit, its plan. The
 * reason names what Cencori has spent, so it goes to the logs and the customer is told only that the
 * model is unavailable. Returns that message, or null when the refusal is about the request itself.
 */
export function accountRefusal(status: number, reason: string): string | null {
    if (status !== 401 && status !== 402 && status !== 403) return null;
    // A maker refusing the content also answers 403, and that the customer has to hear.
    if (status === 403 && /content|safety|moderation|guideline|policy/i.test(reason)) return null;
    console.error(`[Vercel] Cencori's account was refused (${status}): ${reason.slice(0, 300)}`);
    return 'This model is temporarily unavailable. Nothing was charged. Try again later, or use another model.';
}
