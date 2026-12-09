/**
 * The person's connected apps (Gmail, Google Calendar, Slack, GitHub…), used by a bot right in its
 * conversation, as its computer uses them through the connectors MCP server: connected_apps says
 * what there is (the apps, then an app's actions, then what one action takes), use_app does it.
 * Each call is charged to the turn like any connector call (lib/tensor-connectors.ts runTensorTool).
 */
import type { ServedConnection, ServedTool } from "@/lib/connectors/mcp-endpoint";

/** The longest an app's answer goes back to the model: an inbox can be very long. */
export const MAX_RESULT_CHARS = 14_000;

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

/** An app's answer, cut to what the model can take in. */
export function resultText(data: unknown): string {
  const text = typeof data === "string" ? data : JSON.stringify(data ?? null);
  return text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}… (cut short: ask for fewer, or narrower)` : text;
}
