import "server-only";

import { getMainSiteUrl } from "@/lib/main-site-url";

/**
 * Calling Cencori's own signed-in routes as a business's owner, from the server: a session made
 * for them for the call and deleted after. For work that runs with nobody's browser, such as the
 * owner texting on WhatsApp (lib/studio/owner-whatsapp.ts) or Tensor getting a business's
 * assistant ready (lib/tensor-business-assistant.ts), so those go through the same checks,
 * billing and steps as the app.
 */
export async function asOwner<T>(userId: string, run: (token: string) => Promise<T>): Promise<T> {
    const { auth } = await import("@/lib/auth/better-auth");
    const ctx = await auth.$context;
    const session = await ctx.internalAdapter.createSession(userId, true);
    try {
        return await run(session.token);
    } finally {
        await ctx.internalAdapter.deleteSession(session.token).catch(() => undefined);
    }
}

/** Where this server reaches its own routes. */
export const studioOrigin = () => (process.env.STUDIO_INTERNAL_ORIGIN || getMainSiteUrl("/")).replace(/\/$/, "");
