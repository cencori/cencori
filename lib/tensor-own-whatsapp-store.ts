import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptApiKey, encryptApiKey } from "@/lib/encryption";

/*
 * The chats of someone's own WhatsApp (lib/tensor-own-whatsapp.ts): read out of Meta's deliveries,
 * and kept (database/brimble/9820_tensor_own_whatsapp_meta.sql). Meta sends the chats from before
 * once, then each new message both ways; it cannot be asked for them again.
 */

const MESSAGES = "tensor_own_whatsapp_messages";
const PEOPLE = "tensor_own_whatsapp_people";
const DAY_MS = 24 * 60 * 60_000;
export const KEPT_DAYS = 180;
const ROWS_AT_ONCE = 500;
const TEXT_MAX = 4_096;

export type Chat = { person: string; name: string | null; lastInAt: string | null; lastOutAt: string | null };
export type Message = { id: string; mine: boolean; at: number; text: string };
type Kept = Message & { person: string };
type Name = { person: string; name: string; saved: boolean };

/** What one delivery holds for one number. */
export type Delivery = {
  messages: Kept[];
  names: Name[];
  edits: Array<{ id: string; text: string }>;
  /** Deleted by whoever wrote them. */
  gone: string[];
  /** Ours that WhatsApp did not deliver. */
  failed: Array<{ id: string; why: string }>;
  /** Messages people have just sent them. */
  fresh: Array<{ id: string; person: string; name: string | null; text: string }>;
  history: { progress: number; declined: boolean } | null;
};

type RawMessage = Record<string, unknown> & { id?: string; from?: string; from_user_id?: string; to?: string; to_user_id?: string; timestamp?: string | number; type?: string };

const digits = (value: unknown) => (typeof value === "string" ? value.replace(/\D/g, "") : "");
const whoIs = (number: unknown, id: unknown) => digits(number) || (typeof id === "string" ? id : "");

const LABELS: Record<string, string> = {
  image: "photo", video: "video", audio: "voice note", document: "file", sticker: "sticker", location: "location", contacts: "contact card",
  media_placeholder: "photo, video, voice note or file",
};

/** What a message says, as words. */
export function wordsOf(message: Record<string, unknown>): string {
  const type = String(message.type ?? "");
  const part = (message[type] ?? {}) as { body?: string; caption?: string; text?: string; filename?: string; name?: string; button_reply?: { title?: string }; list_reply?: { title?: string } };
  const written = part.body || part.caption || part.text || part.button_reply?.title || part.list_reply?.title || part.filename || part.name || "";
  const label = type === "text" || type === "button" || type === "interactive" ? "" : `[${LABELS[type] ?? "something not readable here"}]`;
  return `${label} ${written}`.trim().slice(0, TEXT_MAX) || "[something not readable here]";
}

/** Everything a delivery from Meta holds, by the number it is for. */
export function readDelivery(payload: unknown): Map<string, Delivery> {
  const out = new Map<string, Delivery>();
  type Value = {
    metadata?: { phone_number_id?: string; display_phone_number?: string };
    contacts?: Array<{ wa_id?: string; user_id?: string; profile?: { name?: string } }>;
    messages?: RawMessage[];
    message_echoes?: RawMessage[];
    statuses?: Array<{ id?: string; status?: string; errors?: Array<{ title?: string; message?: string }> }>;
    history?: Array<{ metadata?: { progress?: number }; errors?: unknown[]; threads?: Array<{ id?: string; context?: { wa_id?: string; user_id?: string }; messages?: RawMessage[] }> }>;
    state_sync?: Array<{ type?: string; action?: string; contact?: { full_name?: string; first_name?: string; phone_number?: string; user_id?: string } }>;
  };
  const entries = (payload as { entry?: Array<{ changes?: Array<{ field?: string; value?: Value }> }> } | null)?.entry ?? [];
  for (const { field, value } of entries.flatMap((entry) => entry.changes ?? [])) {
    const number = value?.metadata?.phone_number_id;
    if (!number || !value) continue;
    const held: Delivery = out.get(number) ?? { messages: [], names: [], edits: [], gone: [], failed: [], fresh: [], history: null };
    out.set(number, held);
    const own = digits(value.metadata?.display_phone_number);

    const add = (message: RawMessage, person: string, mine: boolean): boolean => {
      const change = message[message.type ?? ""] as { original_message_id?: string; message?: Record<string, unknown> } | undefined;
      if (message.type === "revoke") {
        if (change?.original_message_id) held.gone.push(change.original_message_id);
        return false;
      }
      if (message.type === "edit") {
        if (change?.original_message_id && change.message) held.edits.push({ id: change.original_message_id, text: wordsOf(change.message) });
        return false;
      }
      const at = Number(message.timestamp) * 1000;
      // A reaction or a notice from WhatsApp is not something said; notes to oneself are not a chat.
      if (!message.id || !person || person === own || !Number.isFinite(at) || at <= 0 || message.type === "reaction" || message.type === "system") return false;
      held.messages.push({ id: message.id, person, mine, at, text: wordsOf(message) });
      return true;
    };

    if (field === "messages") {
      for (const message of value.messages ?? []) {
        const person = whoIs(message.from, message.from_user_id);
        const name = value.contacts?.find((one) => whoIs(one.wa_id, one.user_id) === person)?.profile?.name?.trim() || null;
        if (name && person) held.names.push({ person, name: name.slice(0, 120), saved: false });
        if (add(message, person, false)) held.fresh.push({ id: message.id!, person, name, text: wordsOf(message) });
      }
      for (const one of value.statuses ?? []) if (one.id && one.status === "failed") held.failed.push({ id: one.id, why: one.errors?.[0]?.message ?? one.errors?.[0]?.title ?? "no reason given" });
    }
    // The history's photos and files come on their own afterwards, as echoes or messages.
    if (field === "smb_message_echoes" || field === "history") for (const echo of value.message_echoes ?? []) add(echo, whoIs(echo.to, echo.to_user_id), true);
    if (field === "history") {
      for (const message of value.messages ?? []) add(message, whoIs(message.from, message.from_user_id), false);
      for (const part of value.history ?? []) {
        for (const thread of part.threads ?? []) {
          const person = whoIs(thread.id ?? thread.context?.wa_id, thread.context?.user_id);
          for (const message of thread.messages ?? []) add(message, person, Boolean(message.from) && !message.from_user_id && digits(message.from) !== person);
        }
        held.history = { progress: Math.max(held.history?.progress ?? 0, Math.round(Number(part.metadata?.progress) || 0)), declined: (held.history?.declined ?? false) || Boolean(part.errors?.length) };
      }
    }
    if (field === "smb_app_state_sync") {
      for (const { contact, action } of value.state_sync ?? []) {
        const person = whoIs(contact?.phone_number, contact?.user_id);
        const name = (contact?.full_name || contact?.first_name || "").trim();
        if (person && name && action !== "remove") held.names.push({ person, name: name.slice(0, 120), saved: true });
      }
    }
  }
  return out;
}

const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};

/** The last of each, by id: one statement cannot touch a row twice. */
const lastOfEach = <T,>(rows: T[], id: (row: T) => string) => [...new Map(rows.map((row) => [id(row), row])).values()];

export async function keep(admin: SupabaseClient, userId: string, given: Pick<Delivery, "messages" | "names">): Promise<void> {
  const messages = lastOfEach(given.messages, (one) => one.id);
  // A name from their own contacts is not replaced by one people gave themselves.
  const names = lastOfEach([...given.names].sort((a, b) => Number(a.saved) - Number(b.saved)), (one) => one.person);
  for (let i = 0; i < Math.max(messages.length, names.length); i += ROWS_AT_ONCE) {
    const { error } = await admin.rpc("tensor_own_whatsapp_keep", {
      p_user_id: userId,
      p_messages: messages.slice(i, i + ROWS_AT_ONCE).map((one) => ({ id: one.id, person: one.person, mine: one.mine, at: new Date(one.at).toISOString(), body: encryptApiKey(one.text, userId) })),
      p_people: names.slice(i, i + ROWS_AT_ONCE),
    });
    fail(error);
  }
}

export async function rewrite(admin: SupabaseClient, userId: string, edits: Delivery["edits"]): Promise<void> {
  for (const edit of edits) {
    const { error } = await admin.from(MESSAGES).update({ body_encrypted: encryptApiKey(edit.text, userId) }).eq("user_id", userId).eq("message_id", edit.id);
    fail(error);
  }
}

/** Takes messages out; whose chats they were in. */
export async function drop(admin: SupabaseClient, userId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const { data, error } = await admin.rpc("tensor_own_whatsapp_drop", { p_user_id: userId, p_ids: ids });
  fail(error);
  return ((data ?? []) as Array<{ person: string }>).map((row) => row.person);
}

/** Everyone who wrote to them since, the latest first. */
export async function listChats(admin: SupabaseClient, userId: string, since: string, limit = 1_000): Promise<Chat[]> {
  const { data, error } = await admin.from(PEOPLE).select("person, name, last_in, last_out").eq("user_id", userId).gte("last_in", since).order("last_in", { ascending: false }).limit(limit);
  fail(error);
  return ((data ?? []) as Array<{ person: string; name: string | null; last_in: string | null; last_out: string | null }>).map((row) => ({ person: row.person, name: row.name, lastInAt: row.last_in, lastOutAt: row.last_out }));
}

export async function nameOf(admin: SupabaseClient, userId: string, who: string): Promise<string | null> {
  const { data, error } = await admin.from(PEOPLE).select("name").eq("user_id", userId).eq("person", who).maybeSingle();
  fail(error);
  return (data as { name: string | null } | null)?.name ?? null;
}

/** The newest messages with one person, oldest first. */
export async function listMessages(admin: SupabaseClient, userId: string, who: string, limit: number): Promise<Message[]> {
  const { data, error } = await admin.from(MESSAGES).select("message_id, mine, at, body_encrypted").eq("user_id", userId).eq("person", who).order("at", { ascending: false }).limit(limit);
  fail(error);
  const open = (value: string) => {
    try {
      return decryptApiKey(value, userId);
    } catch {
      return "[could not be read]";
    }
  };
  return ((data ?? []) as Array<{ message_id: string; mine: boolean; at: string; body_encrypted: string }>).map((row) => ({ id: row.message_id, mine: row.mine, at: Date.parse(row.at), text: open(row.body_encrypted) })).reverse();
}

export async function forgetOldMessages(admin: SupabaseClient, now: number): Promise<void> {
  const { error } = await admin.from(MESSAGES).delete().lt("at", new Date(now - KEPT_DAYS * DAY_MS).toISOString());
  if (error) console.error("[Tensor Own WhatsApp] Forgetting old messages failed", error.message);
}
