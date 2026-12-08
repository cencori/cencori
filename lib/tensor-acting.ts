import "server-only";

import type { User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { ACTING_TOKEN_PREFIX, readTensorCloudConfig, verifyActingToken } from "@/lib/tensor-cloud";

/**
 * A request one of a person's bots makes as them (lib/tensor-actions.ts), when its bearer is an
 * acting token: the person it is for, read as a sign-in would give them. Undefined when the bearer
 * is not an acting token at all, null when it is one that does not hold.
 */
export async function actingSession(token: string): Promise<{ admin: ReturnType<typeof createAdminClient>; user: User } | null | undefined> {
  if (!token.startsWith(ACTING_TOKEN_PREFIX)) return undefined;
  const config = readTensorCloudConfig();
  const userId = config ? verifyActingToken(token, config.taskTokenSecret) : null;
  if (!userId) return null;
  const { adminUsers } = await import("@/lib/auth/admin-users");
  const { data } = await adminUsers.getUserById(userId);
  return data?.user ? { admin: createAdminClient(), user: data.user } : null;
}
