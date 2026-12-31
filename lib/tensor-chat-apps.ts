/**
 * The person's connected apps (Gmail, Google Calendar, Slack, GitHub…), used by a bot right in its
 * conversation, as its computer uses them through the connectors MCP server: connected_apps says
 * what there is (the apps, then an app's actions, then what one action takes), use_app does it.
 * Each call is charged to the turn like any connector call (lib/tensor-connectors.ts runTensorTool).
 */
import { decodedText } from "@/lib/tensor-github-files";
import type { ServedConnection, ServedTool } from "@/lib/connectors/mcp-endpoint";

/** The longest an app's answer goes back to the model, once made compact (compactResult). */
export const MAX_RESULT_CHARS = 40_000;
/** Each text in it at most this long: an email's body, a page's content. */
const MAX_TEXT_CHARS = 1_500;
/** A file's own text, when it comes whole. */
const MAX_FILE_CHARS = 30_000;
/** Each list in it at most this many: 50 emails, 50 events. */
const MAX_ITEMS = 50;

function same(a: string, b: string): boolean {
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  return plain(a) === plain(b);
}

/** The connection they mean, by the app's name or slug ("Gmail", "google calendar", "googlecalendar"). */
export function findConnection(connections: ServedConnection[], app: string): ServedConnection | null {
  const asked = app.trim();
  if (!asked) return null;
  return connections.find((one) => same(one.name, asked) || same(one.slug, asked)) ?? null;
}

/** What Tensor is told of an app that signed them out: what happened, and the way back. */
export function signedOutNote(app: string): string {
  return `${app} was connected, but it has signed them out, so it can't be used until they sign in again. Say that plainly (it was connected; it signed them out; never that it was not connected) and offer to reconnect it: connect_app, at once if they asked for something that needs it. Without connect_app, they reconnect it in Tensor's Settings, under Connections (an app they added by its address, always there).`;
}

/** What an action does to the world, from its method: reads, acts (sends, makes, changes) or removes. */
function kindOf(method: string): "reads" | "acts" | "removes" {
  return method === "GET" ? "reads" : method === "DELETE" ? "removes" : "acts";
}

/** The action they mean, by its name with or without the app's prefix ("send_email", "GMAIL_SEND_EMAIL"). */
export function findTool(connection: ServedConnection, action: string): ServedTool | null {
  const asked = action.trim().toLowerCase();
  if (!asked) return null;
  const prefix = `${connection.state.toolkit}_`.toLowerCase();
  const operation =
    connection.operations.find((one) => one.name === asked) ??
    connection.operations.find((one) => one.name === `${prefix}${asked}`) ??
    connection.operations.find((one) => one.name.replace(prefix, "") === asked.replace(prefix, ""));
  return operation ? { name: operation.name, connection, operation } : null;
}

/** Said with every list of their apps: a short list was once told to someone as all Tensor can connect (2026-12-27). */
const NOT_ALL = "These are only the apps they have connected so far, not all they could: there are close to 2,000. Never say these are the only ones; whether another can be connected is known only by trying connect_app with its name.";

/**
 * What connected_apps answers: with no app, their apps and a few of each one's most-used actions;
 * with an app, all its actions in a line each; with an action too, exactly what it takes.
 */
export function describeApps(connections: ServedConnection[], app?: string, action?: string, signedOut: string[] = []): Record<string, unknown> {
  const out = signedOut.length ? { signed_out: signedOut.map((name) => ({ app: name, note: signedOutNote(name) })) } : {};
  if (!app?.trim()) {
    if (!connections.length) return { ...out, apps: [], note: "No apps are connected. To connect one: connect_app (in a scheduled run, with nobody here, tell them it needs connecting)." };
    return {
      apps: connections.map((connection) => {
        const important = connection.operations.filter((one) => one.managed?.important);
        return {
          app: connection.name,
          actions: connection.operations.length,
          most_used: (important.length ? important : connection.operations).slice(0, 10).map((one) => one.name),
        };
      }),
      ...out,
      note: `Ask with an app for all its actions, and with an action too for what it takes. ${NOT_ALL}`,
    };
  }
  const connection = findConnection(connections, app);
  if (!connection) {
    const gone = signedOut.find((name) => same(name, app));
    if (gone) return { error: signedOutNote(gone) };
    return { error: `${app} is not connected. Connected so far: ${connections.map((one) => one.name).join(", ") || "none"}. ${NOT_ALL} To connect it: connect_app (in a scheduled run, with nobody here, tell them it needs connecting).` };
  }
  if (!action?.trim()) {
    return {
      app: connection.name,
      ...(connection.about ? { about: connection.about } : {}),
      actions: connection.operations.map((one) => ({
        action: one.name,
        does: (one.description ?? "").replace(/\s+/g, " ").slice(0, 160),
        kind: kindOf(one.method),
        ...(connection.asksFirst?.includes(one.name) ? { asks_first: true } : {}),
      })),
    };
  }
  const tool = findTool(connection, action);
  if (!tool) return { error: `${connection.name} has no action called ${action}. Ask connected_apps with only the app for its actions.` };
  return {
    app: connection.name,
    action: tool.operation.name,
    does: tool.operation.description ?? "",
    kind: kindOf(tool.operation.method),
    ...(connection.asksFirst?.includes(tool.operation.name)
      ? { asks_first: true, note: "This one waits for their yes: calling it gives back a confirm. Tell them exactly what it will do first (for an order: what, from where, the total, and how it is paid), and call use_app with only that confirm once they agree in their next message." }
      : {}),
    input: tool.operation.parameters ?? { type: "object", properties: {} },
  };
}

/**
 * An app's answer made compact, so many records fit where a few whole ones would: HTML as its text,
 * long texts trimmed, binary data left out, long lists to their first items with the rest counted.
 * An inbox's 25 emails come back with sender, subject and the start of each, not two whole ones.
 */
export function compactResult(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return compactText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth > 10) return "…";
  if (Array.isArray(value)) {
    const kept = value.slice(0, MAX_ITEMS).map((item) => compactResult(item, depth + 1));
    return value.length > MAX_ITEMS ? [...kept, `… and ${value.length - MAX_ITEMS} more`] : kept;
  }
  const out: Record<string, unknown> = {};
  // A file from a GitHub connected the earlier way: its text, which comes encoded, not the start of the encoding.
  const file = value as { encoding?: unknown; content?: unknown };
  if (file.encoding === "base64" && typeof file.content === "string") {
    const text = decodedText(file.content);
    const { content: _encoded, ...rest } = value as Record<string, unknown>;
    void _encoded;
    return { ...(compactResult(rest, depth + 1) as object), encoding: "text", content: text === null ? "[not text, left out]" : text.length > MAX_FILE_CHARS ? `${text.slice(0, MAX_FILE_CHARS)}… (cut)` : text };
  }
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = compactResult(item, depth + 1);
  return out;
}

function compactText(text: string): string {
  // Binary data (an attachment, an image) as base64: nothing to read in it.
  if (text.length > 300 && /^[A-Za-z0-9+/=_-]+$/.test(text)) return "[binary data, left out]";
  let plain = text;
  if (/<(html|body|div|table|p|br|span|td)\b/i.test(plain)) {
    plain = plain
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, " ")
      .trim();
  }
  return plain.length > MAX_TEXT_CHARS ? `${plain.slice(0, MAX_TEXT_CHARS)}… (cut)` : plain;
}

/** An app's answer, compact, then cut to what the model can take in. `whole`: text that has to stay as it is, like code. */
export function resultText(data: unknown, whole = false): string {
  const text = whole && typeof data === "string" ? data : typeof data === "string" ? compactText(data) : JSON.stringify(compactResult(data ?? null));
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}… (cut short: ask for fewer, or narrower)` : text;
}

/** The names of an answer's fields, never what they hold: for working out a shape nobody documents. */
export function fieldNames(data: unknown): string[] {
  const names = new Set<string>();
  const walk = (value: unknown, path: string, depth: number) => {
    if (names.size >= 60 || depth > 5 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) return walk(value[0], `${path}[]`, depth + 1);
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const name = path ? `${path}.${key}` : key;
      names.add(name.slice(0, 100));
      walk(item, name, depth + 1);
    }
  };
  let value = data;
  if (typeof data === "string") {
    try {
      value = JSON.parse(data);
    } catch {
      return [];
    }
  }
  walk(value, "", 0);
  return [...names];
}

/** Something an app answered with, by the IDs another action needs to reach it, and what it is. */
export type FoundItem = { label: string | null; ids: Record<string, string> };

// IDs only: never a field named for a secret (key, token, secret), even when it looks like one.
const ID_KEY = /^(id|uid|[a-z]*_id|[a-z]*Id|[a-z]*ID)$/;
const LABEL_KEYS = ["subject", "title", "name", "summary", "fileName", "filename", "displayName", "fromAddress", "from", "sender", "email", "emailAddress", "pretty_name"];
const MAX_FOUND = 15;
const MAX_IDS_EACH = 6;

/**
 * The IDs in an app's answer, each with what it is (an email's subject, an event's title, a file's
 * name): kept with the bot's message, so the next message can act on them (reply to that email)
 * without searching for it again.
 */
export function foundIds(data: unknown): FoundItem[] {
  const found: FoundItem[] = [];
  const seen = new Set<string>();
  const walk = (value: unknown, depth: number) => {
    if (found.length >= MAX_FOUND || depth > 6 || value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    const record = value as Record<string, unknown>;
    const ids: Record<string, string> = {};
    for (const [key, item] of Object.entries(record)) {
      if (Object.keys(ids).length >= MAX_IDS_EACH) break;
      if (!ID_KEY.test(key)) continue;
      if ((typeof item === "string" && item.length > 0 && item.length <= 100 && !/\s/.test(item)) || (typeof item === "number" && Number.isFinite(item))) ids[key] = String(item);
    }
    if (Object.keys(ids).length) {
      const labelKey = LABEL_KEYS.find((key) => typeof record[key] === "string" && (record[key] as string).trim());
      const label = labelKey ? (record[labelKey] as string).replace(/\s+/g, " ").trim().slice(0, 70) : null;
      const key = JSON.stringify(ids);
      if (!seen.has(key)) {
        seen.add(key);
        found.push({ label, ids });
      }
    }
    for (const item of Object.values(record)) if (item && typeof item === "object") walk(item, depth + 1);
  };
  walk(data, 0);
  return found;
}
