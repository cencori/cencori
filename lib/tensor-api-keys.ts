import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { decryptApiKey, encryptApiKey } from "@/lib/encryption";
import type { createAdminClient } from "@/lib/supabaseAdmin";

/**
 * Tensor API keys: an account's keys for the Tensor API (lib/tensor-api.ts), made and revoked in
 * Settings on the web. A key is `tak_` and 32 random characters, kept only as its hash; it is shown
 * once, when it is made. A key may name a webhook, told how each of its turns ended, signed with a
 * secret of its own (kept sealed, also shown once).
 */

type Admin = ReturnType<typeof createAdminClient>;

const TABLE = "tensor_api_keys";
export const KEY_PREFIX = "tak_";
/** Live keys an account may have at once. */
export const MAX_KEYS = 10;
/** How often a key's last use is written: not on every request. */
const LAST_USED_EVERY_MS = 5 * 60_000;

export type ApiKeyRow = {
  id: string;
  user_id: string;
  name: string;
  key_hash: string;
  last4: string;
  webhook_url: string | null;
  webhook_secret_sealed: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

export class ApiKeyError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
  }
}

const hash = (key: string) => createHash("sha256").update(key).digest("hex");

/** What a key's owner is shown of it. Never its hash or secret. */
export function apiKeyJson(row: ApiKeyRow) {
  return {
    id: row.id,
    name: row.name,
    last4: row.last4,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    webhook_url: row.webhook_url,
  };
}

function normalizeName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  return name && name.length <= 60 ? name : null;
}

/** A webhook address: https only (http only for this computer, in development), no credentials in it. */
export function normalizeWebhookUrl(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password) return undefined;
    if (url.protocol === "https:") return url.toString();
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) && process.env.NODE_ENV !== "production") return url.toString();
    return undefined;
  } catch {
    return undefined;
  }
}

const newWebhookSecret = () => `whsec_${randomBytes(24).toString("base64url")}`;

export async function listApiKeys(admin: Admin, userId: string): Promise<ApiKeyRow[]> {
  const { data, error } = await admin.from(TABLE).select("*").eq("user_id", userId).is("revoked_at", null).order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as ApiKeyRow[];
}

export async function createApiKey(
  admin: Admin,
  userId: string,
  input: { name: unknown; webhook_url?: unknown },
): Promise<{ row: ApiKeyRow; secret: string; webhookSecret: string | null }> {
  const name = normalizeName(input.name);
  if (!name) throw new ApiKeyError("Give the key a name, up to 60 characters.", 400, "bad_name");
  const webhookUrl = normalizeWebhookUrl(input.webhook_url ?? null);
  if (webhookUrl === undefined) throw new ApiKeyError("The webhook must be an https address.", 400, "bad_webhook");
  if ((await listApiKeys(admin, userId)).length >= MAX_KEYS) {
    throw new ApiKeyError(`An account can have ${MAX_KEYS} keys at once. Revoke one to make another.`, 409, "key_limit");
  }
  const secret = `${KEY_PREFIX}${randomBytes(24).toString("base64url")}`;
  const webhookSecret = webhookUrl ? newWebhookSecret() : null;
  const { data, error } = await admin
    .from(TABLE)
    .insert({
      user_id: userId,
      name,
      key_hash: hash(secret),
      last4: secret.slice(-4),
      webhook_url: webhookUrl,
      webhook_secret_sealed: webhookSecret ? encryptApiKey(webhookSecret, userId) : null,
    })
    .select("*")
    .single();
  if (error || !data) throw error ?? new Error("The key could not be made.");
  return { row: data as ApiKeyRow, secret, webhookSecret };
}

/** Renames a key or changes its webhook. A webhook set anew, or moved, gets a new secret. */
export async function updateApiKey(
  admin: Admin,
  userId: string,
  id: string,
  input: { name?: unknown; webhook_url?: unknown },
): Promise<{ row: ApiKeyRow; webhookSecret: string | null }> {
  const found = await readOwnKey(admin, userId, id);
  if (!found) throw new ApiKeyError("That key does not exist.", 404, "not_found");
  const patch: Partial<ApiKeyRow> = {};
  let webhookSecret: string | null = null;
  if (input.name !== undefined) {
    const name = normalizeName(input.name);
    if (!name) throw new ApiKeyError("Give the key a name, up to 60 characters.", 400, "bad_name");
    patch.name = name;
  }
  if (input.webhook_url !== undefined) {
    const webhookUrl = normalizeWebhookUrl(input.webhook_url);
    if (webhookUrl === undefined) throw new ApiKeyError("The webhook must be an https address.", 400, "bad_webhook");
    if (webhookUrl !== found.webhook_url) {
      patch.webhook_url = webhookUrl;
      webhookSecret = webhookUrl ? newWebhookSecret() : null;
      patch.webhook_secret_sealed = webhookSecret ? encryptApiKey(webhookSecret, userId) : null;
    }
  }
  if (Object.keys(patch).length === 0) return { row: found, webhookSecret: null };
  const { data, error } = await admin.from(TABLE).update(patch).eq("id", id).eq("user_id", userId).select("*").single();
  if (error || !data) throw error ?? new Error("The key could not be changed.");
  return { row: data as ApiKeyRow, webhookSecret };
}

export async function revokeApiKey(admin: Admin, userId: string, id: string): Promise<boolean> {
  const { data, error } = await admin
    .from(TABLE)
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .select("id");
  if (error) throw error;
  return (data ?? []).length > 0;
}

async function readOwnKey(admin: Admin, userId: string, id: string): Promise<ApiKeyRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const { data, error } = await admin.from(TABLE).select("*").eq("id", id).eq("user_id", userId).is("revoked_at", null).maybeSingle();
  if (error) throw error;
  return (data as ApiKeyRow | null) ?? null;
}

/** A key by id, revoked or not: a turn's webhook is looked up by the key that asked for it. */
export async function readApiKeyById(admin: Admin, id: string): Promise<ApiKeyRow | null> {
  const { data } = await admin.from(TABLE).select("*").eq("id", id).maybeSingle();
  return (data as ApiKeyRow | null) ?? null;
}

/** The live key a request carries (`Authorization: Bearer tak_…`), or null. */
export async function resolveApiKey(admin: Admin, authorization: string | null): Promise<ApiKeyRow | null> {
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? null;
  if (!token || !token.startsWith(KEY_PREFIX) || token.length > 100) return null;
  const digest = hash(token);
  const { data, error } = await admin.from(TABLE).select("*").eq("key_hash", digest).is("revoked_at", null).maybeSingle();
  if (error || !data) return null;
  const row = data as ApiKeyRow;
  // Looked up by its hash already; compared again in constant time all the same.
  if (!timingSafeEqual(Buffer.from(row.key_hash), Buffer.from(digest))) return null;
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > LAST_USED_EVERY_MS) {
    void admin.from(TABLE).update({ last_used_at: new Date().toISOString() }).eq("id", row.id).then(() => undefined, () => undefined);
  }
  return row;
}

/** The secret a key's webhook is signed with, unsealed. */
export function webhookSecretOf(row: ApiKeyRow): string | null {
  if (!row.webhook_secret_sealed) return null;
  try {
    return decryptApiKey(row.webhook_secret_sealed, row.user_id);
  } catch {
    return null;
  }
}
