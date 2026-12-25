import type { SupabaseClient } from "@supabase/supabase-js";
import { tensorModel } from "@/lib/tensor-models";

type Admin = SupabaseClient;

export type TensorProfile = {
  avatarUrl: string | null;
  email: string;
  firstName: string | null;
  lastName: string | null;
  username: string | null;
  /** Tensor's voice for them, a key from lib/tensor-voices.ts; null is the default. */
  voice: string | null;
  /** Tensor's face for them ({ person, tone, background }, the avatar maker's); null is the robot. */
  tensorAvatar: TensorAvatar | null;
  /** The name they gave Tensor (Tensor 2.0); null is "Tensor". */
  tensorName: string | null;
  /** The model they chose to be answered with (lib/tensor-models.ts); null is Maximo. */
  model: string | null;
};

/**
 * Handles the product needs for itself, so nobody can take one and make a route ambiguous later.
 *
 * Kept here rather than in a check constraint because it will grow with the product, and a
 * constraint is a poor place for a list that changes.
 */
const RESERVED_USERNAMES = new Set([
  "about", "account", "accounts", "admin", "administrator", "api", "auth", "tensor", "billing",
  "blog", "cencori", "contact", "dashboard", "docs", "help", "home", "internal", "legal", "login",
  "logout", "me", "new", "null", "org", "organization", "orgs", "pricing", "privacy", "profile",
  "root", "settings", "signin", "signout", "signup", "static", "status", "support", "system",
  "team", "terms", "undefined", "user", "users", "www",
]);

/** Mirrors the constraint the table carries, so a bad handle is refused before it reaches Postgres. */
const USERNAME_SHAPE = /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]*[a-zA-Z0-9])?$/;

export type UsernameProblem =
  | { ok: true; value: string | null }
  | { ok: false; reason: string };

export function validateUsername(raw: unknown): UsernameProblem {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, reason: "That username is not valid." };
  const value = raw.trim();
  if (!value) return { ok: true, value: null };
  if (value.length < 5) return { ok: false, reason: "Usernames are at least 5 characters." };
  if (value.length > 15) return { ok: false, reason: "Usernames are at most 15 characters." };
  if (!USERNAME_SHAPE.test(value)) {
    return {
      ok: false,
      reason: "Use letters, numbers, hyphens and underscores, starting and ending with a letter or number.",
    };
  }
  if (RESERVED_USERNAMES.has(value.toLowerCase())) {
    return { ok: false, reason: "That username is reserved." };
  }
  return { ok: true, value };
}

/** Trimmed, capped, and empty-as-absent — a name someone cleared should not persist as "". */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().slice(0, 80);
  return value || null;
}

export function profileJson(
  row: Record<string, unknown> | null,
  user: { email?: string | null; user_metadata?: Record<string, unknown> | null },
): TensorProfile {
  const metadata = user.user_metadata ?? {};
  const fullName = typeof metadata.full_name === "string"
    ? metadata.full_name
    : typeof metadata.name === "string"
      ? metadata.name
      : "";
  const [metaFirst, ...metaRest] = fullName.trim().split(/\s+/).filter(Boolean);
  const metaAvatar = typeof metadata.avatar_url === "string"
    ? metadata.avatar_url
    : typeof metadata.picture === "string"
      ? metadata.picture
      : null;

  // The profile wins wherever it has an answer; sign-in metadata only fills what was never set,
  // so a name someone deliberately cleared does not come back from the identity provider.
  return {
    avatarUrl: (row?.avatar_url as string | null) ?? metaAvatar,
    email: user.email ?? "",
    firstName: (row?.first_name as string | null) ?? metaFirst ?? null,
    lastName: (row?.last_name as string | null) ?? (metaRest.join(" ") || null),
    username: (row?.username as string | null) ?? null,
    voice: (row?.tensor_voice as string | null) ?? null,
    tensorAvatar: readTensorAvatar(row?.tensor_avatar),
    tensorName: cleanTensorName(row?.tensor_name) ?? null,
    model: tensorModel(row?.tensor_model)?.id ?? null,
  };
}

export type TensorAvatar = { person: string; tone: string; background: string };

/**
 * A face as the avatar maker sends it, checked for shape only (the web knows the faces): short
 * words, and a background colour as #rrggbb. Null for anything else.
 */
export function cleanTensorAvatar(value: unknown): TensorAvatar | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const word = (one: unknown) => (typeof one === "string" && /^[\p{L}\p{N} '\-]{1,40}$/u.test(one) ? one : null);
  const person = word(raw.person);
  const tone = word(raw.tone);
  const background = typeof raw.background === "string" && /^#[0-9a-f]{6}$/i.test(raw.background) ? raw.background : null;
  return person && tone && background ? { person, tone, background } : null;
}

export function readTensorAvatar(value: unknown): TensorAvatar | null {
  if (typeof value !== "string") return null;
  try {
    return cleanTensorAvatar(JSON.parse(value));
  } catch {
    return null;
  }
}

export async function readProfileRow(admin: Admin, userId: string) {
  const { data } = await admin.from("user_profiles").select("*").eq("id", userId).maybeSingle();
  return (data as Record<string, unknown> | null) ?? null;
}

/**
 * Writes the fields that were actually sent, leaving the rest alone.
 *
 * A patch that omits a field must not blank it: the desktop sends one field at a time as it is
 * edited, and a whole-row write would erase whatever the person had not touched.
 */
export async function writeProfile(
  admin: Admin,
  userId: string,
  patch: Record<string, string | null>,
): Promise<{ error: string | null }> {
  if (Object.keys(patch).length === 0) return { error: null };
  const { error } = await admin
    .from("user_profiles")
    .upsert({ id: userId, ...patch, updated_at: new Date().toISOString() }, { onConflict: "id" });
  if (!error) return { error: null };

  const detail = `${error.message ?? ""} ${error.details ?? ""}`;
  // The unique index is the authority on a taken handle, not the read that preceded it: two
  // requests can both find it free and only one can have it.
  //
  // Only when it is *that* index, though. A unique violation on anything else is a different
  // problem wearing the same error code, and telling someone their username is taken when it is
  // not sends them off renaming something that was never the matter.
  if (error.code === "23505" && detail.includes("user_profiles_username_lower_uidx")) {
    return { error: "That username is taken." };
  }
  if (error.code === "23514" && detail.includes("user_profiles_username_format")) {
    return { error: "That username is not valid." };
  }
  console.error("[Tensor Profile] Could not write profile", { code: error.code, detail });
  return { error: "Your profile could not be saved." };
}

/**
 * A name for Tensor as they give it: one to 24 letters, numbers, spaces, dots, apostrophes and
 * hyphens, starting with a letter or number. "Tensor" itself, or nothing, is no name of their own
 * (null). Undefined when it is not a name at all, so a bad one is refused rather than cleared.
 */
export function cleanTensorName(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") return undefined;
  const name = value.replace(/\s+/g, " ").trim();
  if (!name || name.toLowerCase() === "tensor") return null;
  if (name.length > 24 || !/^[\p{L}\p{N}][\p{L}\p{N} .'-]*$/u.test(name)) return undefined;
  return name;
}
