import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Db = ReturnType<typeof createAdminClient>;

/**
 * The emails of an organization's owners and admins, for billing notices.
 * Users' emails live with the sign-in system (auth_users on Brimble), not in
 * a profiles table, so each member is read through adminUsers. Never throws.
 */
export async function organizationAdminEmails(db: Db, organizationId: string): Promise<string[]> {
    try {
        const { data: members } = await db.from("organization_members")
            .select("user_id")
            .eq("organization_id", organizationId)
            .in("role", ["owner", "admin"]);
        const ids = [...new Set(((members ?? []) as Array<{ user_id?: string | null }>).map((m) => m.user_id).filter((id): id is string => !!id))];
        if (ids.length === 0) return [];
        const { adminUsers } = await import("@/lib/auth/admin-users");
        const users = await Promise.all(ids.map((id) => adminUsers.getUserById(id).catch(() => null)));
        return [...new Set(users.map((u) => u?.data?.user?.email?.trim().toLowerCase()).filter((e): e is string => !!e && e.includes("@") && !e.endsWith("@phone.invalid")))];
    } catch (error) {
        console.error("[billing] Could not read owner and admin emails", { organizationId, error });
        return [];
    }
}
