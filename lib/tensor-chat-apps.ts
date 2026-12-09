/**
 * The person's connected apps (Gmail, Google Calendar, Slack, GitHub…), used by a bot right in its
 * conversation, as its computer uses them through the connectors MCP server: connected_apps says
 * what there is (the apps, then an app's actions, then what one action takes), use_app does it.
 * Each call is charged to the turn like any connector call (lib/tensor-connectors.ts runTensorTool).
 */
import type { ServedConnection, ServedTool } from "@/lib/connectors/mcp-endpoint";

/** The longest an app's answer goes back to the model, once made compact (compactResult). */
export const MAX_RESULT_CHARS = 40_000;
/** Each text in it at most this long: an email's body, a page's content. */
const MAX_TEXT_CHARS = 1_500;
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

/**
 * What connected_apps answers: with no app, their apps and a few of each one's most-used actions;
 * with an app, all its actions in a line each; with an action too, exactly what it takes.
 */
export function describeApps(connections: ServedConnection[], app?: string, action?: string): Record<string, unknown> {
  if (!app?.trim()) {
    if (!connections.length) return { apps: [], note: "No apps are connected. To connect one, use connection.start through tensor_do." };
    return {
      apps: connections.map((connection) => {
        const important = connection.operations.filter((one) => one.managed?.important);
        return {
          app: connection.name,
          actions: connection.operations.length,
          most_used: (important.length ? important : connection.operations).slice(0, 10).map((one) => one.name),
        };
      }),
      note: "Ask with an app for all its actions, and with an action too for what it takes.",
    };
  }
  const connection = findConnection(connections, app);
  if (!connection) {
    return { error: `${app} is not connected. Their apps: ${connections.map((one) => one.name).join(", ") || "none"}. To connect it, use connection.start through tensor_do.` };
  }
  if (!action?.trim()) {
    return {
      app: connection.name,
      actions: connection.operations.map((one) => ({ action: one.name, does: (one.description ?? "").replace(/\s+/g, " ").slice(0, 160), kind: kindOf(one.method) })),
    };
  }
  const tool = findTool(connection, action);
  if (!tool) return { error: `${connection.name} has no action called ${action}. Ask connected_apps with only the app for its actions.` };
  return {
    app: connection.name,
    action: tool.operation.name,
    does: tool.operation.description ?? "",
    kind: kindOf(tool.operation.method),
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

/** An app's answer, compact, then cut to what the model can take in. */
export function resultText(data: unknown): string {
  const text = typeof data === "string" ? compactText(data) : JSON.stringify(compactResult(data ?? null));
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}… (cut short: ask for fewer, or narrower)` : text;
}
