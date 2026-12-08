import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { NextRequest } from "next/server";
import type { createAdminClient } from "@/lib/supabaseAdmin";
import { readTensorCloudConfig, signActingToken } from "@/lib/tensor-cloud";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Tensor, operated from a conversation: what a person can do in its screens, one of their bots can
 * do for them when they ask (tensor_actions, then tensor_do, in the conversation's route). Each
 * action calls the very route its screen calls, in-process and as them (an acting token, made here
 * and never sent anywhere), so it checks, refuses and does exactly what the screen would.
 *
 * What cannot be undone, or reaches other people, waits for their yes: the action hands back a
 * confirmation instead of running, and that confirmation only holds once they have written again
 * in the conversation. Billing is not here: a bot does not spend or change plans.
 *
 * A new screen's setting is a new entry here; the bots learn of it from the list.
 */

type Input = Record<string, string | boolean | undefined>;
type Context = { admin: Admin; userId: string };
type Param = { type: "string" | "boolean"; description: string; enum?: string[] };

type Action = {
  name: string;
  area: "projects" | "bots" | "connections" | "memory";
  description: string;
  params: Record<string, Param>;
  required?: string[];
  /** Waits for their yes in the conversation first. */
  confirm?: boolean | ((input: Input) => boolean);
  run: (context: Context, input: Input) => Promise<unknown>;
};

class ActionError extends Error {}

// ---------------------------------------------------------------------------------------------
// Calling a route as them

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response | undefined>;

async function call(
  userId: string,
  // A route's own handler: its context's params are the ones given.
  route: unknown,
  request: { method: string; path: string; params?: Record<string, string>; body?: unknown; query?: Record<string, string> },
): Promise<Record<string, unknown>> {
  const cloud = readTensorCloudConfig();
  if (!cloud) throw new ActionError("Tensor on the web is not available just now.");
  const url = new URL(`http://localhost${request.path}`);
  for (const [key, value] of Object.entries(request.query ?? {})) url.searchParams.set(key, value);
  const handler = route as Handler;
  const response = await handler(
    new NextRequest(url, {
      method: request.method,
      headers: { authorization: `Bearer ${signActingToken(userId, cloud.taskTokenSecret)}`, "content-type": "application/json" },
      ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
    }),
    { params: Promise.resolve(request.params ?? {}) },
  );
  if (!response) throw new ActionError("That could not be done.");
  const data = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) throw new ActionError(typeof data?.error === "string" ? data.error : "That could not be done.");
  return data ?? {};
}

// ---------------------------------------------------------------------------------------------
// Finding what they named

type Project = { id: string; name: string; archived: boolean };

async function theirProjects(admin: Admin, userId: string, archived = false): Promise<Project[]> {
  const { botComputers } = await import("@/lib/tensor-bot-computer");
  let query = admin
    .from("tensor_cloud_tasks")
    .select("id, project_name, archived_at")
    .eq("user_id", userId)
    .not("project_name", "is", null)
    .not("status", "in", "(deleted,failed,spare)")
    .order("updated_at", { ascending: false })
    .limit(200);
  if (!archived) query = query.is("archived_at", null);
  const [{ data }, computers] = await Promise.all([query, botComputers(admin, userId)]);
  return ((data ?? []) as Array<{ id: string; project_name: string; archived_at: string | null }>)
    .filter((row) => !computers.has(row.id))
    .map((row) => ({ id: row.id, name: row.project_name, archived: Boolean(row.archived_at) }));
}

function byName<T extends { id: string; name: string }>(rows: T[], asked: string | undefined, what: string): T {
  const wanted = (asked ?? "").trim().toLowerCase();
  if (!wanted) throw new ActionError(`Say which ${what}.`);
  const found =
    rows.find((row) => row.id === asked?.trim()) ??
    rows.find((row) => row.name.toLowerCase() === wanted) ??
    (() => {
      const close = rows.filter((row) => row.name.toLowerCase().includes(wanted));
      return close.length === 1 ? close[0] : undefined;
    })();
  if (!found) throw new ActionError(`No ${what} of theirs is called "${asked}". Theirs: ${rows.map((row) => row.name).join(", ") || "none"}.`);
  return found;
}

async function project(context: Context, input: Input, archived = false): Promise<Project> {
  return byName(await theirProjects(context.admin, context.userId, archived), input.project as string | undefined, "project");
}

async function bot(context: Context, input: Input): Promise<{ id: string; name: string }> {
  const { data } = await context.admin.from("tensor_bots").select("id, name").eq("user_id", context.userId).is("archived_at", null);
  return byName((data ?? []) as Array<{ id: string; name: string }>, input.bot as string | undefined, "bot");
}

const PROJECT: Param = { type: "string", description: "The project, by name." };

async function routes() {
  const [task, quality, variables, visibility, deployment, bots, oneBot, connectors, connector, memory] = await Promise.all([
    import("@/app/api/tensor/cloud/tasks/[id]/route"),
    import("@/app/api/tensor/cloud/tasks/[id]/quality/route"),
    import("@/app/api/tensor/cloud/tasks/[id]/variables/route"),
    import("@/app/api/tensor/cloud/tasks/[id]/visibility/route"),
    import("@/app/api/tensor/cloud/tasks/[id]/deployment/route"),
    import("@/app/api/tensor/bots/route"),
    import("@/app/api/tensor/bots/[id]/route"),
    import("@/app/api/tensor/connectors/route"),
    import("@/app/api/tensor/connectors/[connectionId]/route"),
    import("@/app/api/tensor/memory/route"),
  ]);
  return { task, quality, variables, visibility, deployment, bots, oneBot, connectors, connector, memory };
}

// ---------------------------------------------------------------------------------------------
// The actions

const ACTIONS: Action[] = [
  {
    name: "projects.list",
    area: "projects",
    description: "Their projects, with each one's live address when it is published.",
    params: { archived: { type: "boolean", description: "Include archived projects." } },
    run: async (context, input) => {
      const rows = await theirProjects(context.admin, context.userId, input.archived === true);
      const { data } = await context.admin.from("tensor_cloud_deployments").select("task_id, name, published_at").eq("user_id", context.userId);
      const live = new Map(((data ?? []) as Array<{ task_id: string; name: string; published_at: string | null }>).filter((row) => row.published_at).map((row) => [row.task_id, row.name]));
      return rows.map((row) => ({ name: row.name, archived: row.archived || undefined, published: live.get(row.id) ?? null }));
    },
  },
  {
    name: "project.settings",
    area: "projects",
    description: "A project's settings as its settings screen shows them: Quality, whether it is published, and its environment variables' names (never their values).",
    params: { project: PROJECT },
    required: ["project"],
    run: async (context, input) => {
      const found = await project(context, input, true);
      const r = await routes();
      const params = { id: found.id };
      const path = `/api/tensor/cloud/tasks/${found.id}`;
      const [quality, published, variables] = await Promise.all([
        call(context.userId, r.quality.GET, { method: "GET", path: `${path}/quality`, params }).catch(() => null),
        call(context.userId, r.deployment.GET, { method: "GET", path: `${path}/deployment`, params }).catch(() => null),
        call(context.userId, r.variables.GET, { method: "GET", path: `${path}/variables`, params }).catch(() => null),
      ]);
      const names = ((variables?.variables ?? []) as Array<{ name: string }>).map((one) => one.name);
      return { project: found.name, archived: found.archived, quality: quality?.quality ?? null, deployment: published?.deployment ?? null, variables: names };
    },
  },
  {
    name: "project.quality",
    area: "projects",
    description: "Turn Quality (comments and bug reports left on the live site) on or off for a project.",
    params: {
      project: PROJECT,
      on: { type: "boolean", description: "On (true) or off (false)." },
      who: { type: "string", enum: ["members", "anyone"], description: "Who may leave comments when it is on: the project's members (default) or anyone." },
    },
    required: ["project", "on"],
    run: async (context, input) => {
      const found = await project(context, input);
      const r = await routes();
      const done = await call(context.userId, r.quality.PUT, {
        method: "PUT",
        path: `/api/tensor/cloud/tasks/${found.id}/quality`,
        params: { id: found.id },
        body: { enabled: input.on === true, mode: input.who === "anyone" ? "anyone" : "members" },
      });
      return { project: found.name, quality: done.quality };
    },
  },
  {
    name: "project.password",
    area: "projects",
    description: "Put a password on a project's live site, or take it off so anyone can open it (leave password out).",
    params: { project: PROJECT, password: { type: "string", description: "The password; leave out to make the site open to anyone." } },
    required: ["project"],
    // Opening a site up to everyone is not something to do on a guess.
    confirm: (input) => !input.password,
    run: async (context, input) => {
      const found = await project(context, input);
      const r = await routes();
      const password = typeof input.password === "string" ? input.password : "";
      await call(context.userId, r.visibility.PUT, {
        method: "PUT",
        path: `/api/tensor/cloud/tasks/${found.id}/visibility`,
        params: { id: found.id },
        body: password ? { mode: "password", password } : { mode: "public" },
      });
      return { project: found.name, site: password ? "password-protected" : "open to anyone" };
    },
  },
  {
    name: "project.variable.set",
    area: "projects",
    description: "Set one of a project's environment variables (an API key, a setting its code reads). A published app gets it at once.",
    params: { project: PROJECT, name: { type: "string", description: "Its name, like STRIPE_KEY." }, value: { type: "string", description: "Its value." } },
    required: ["project", "name", "value"],
    run: async (context, input) => {
      const found = await project(context, input);
      const r = await routes();
      const params = { id: found.id };
      const path = `/api/tensor/cloud/tasks/${found.id}/variables`;
      const current = ((await call(context.userId, r.variables.GET, { method: "GET", path, params })).variables ?? []) as Array<{ name: string; value: string }>;
      const name = String(input.name ?? "").trim();
      const next = [...current.filter((one) => one.name !== name), { name, value: String(input.value ?? "") }];
      await call(context.userId, r.variables.PUT, { method: "PUT", path, params, body: { variables: next } });
      return { project: found.name, set: name };
    },
  },
  {
    name: "project.variable.remove",
    area: "projects",
    description: "Remove one of a project's environment variables.",
    params: { project: PROJECT, name: { type: "string", description: "Its name." } },
    required: ["project", "name"],
    confirm: true,
    run: async (context, input) => {
      const found = await project(context, input);
      const r = await routes();
      const params = { id: found.id };
      const path = `/api/tensor/cloud/tasks/${found.id}/variables`;
      const current = ((await call(context.userId, r.variables.GET, { method: "GET", path, params })).variables ?? []) as Array<{ name: string; value: string }>;
      const name = String(input.name ?? "").trim();
      if (!current.some((one) => one.name === name)) throw new ActionError(`${found.name} has no variable called ${name}.`);
      await call(context.userId, r.variables.PUT, { method: "PUT", path, params, body: { variables: current.filter((one) => one.name !== name) } });
      return { project: found.name, removed: name };
    },
  },
  {
    name: "project.rename",
    area: "projects",
    description: "Rename a project.",
    params: { project: PROJECT, name: { type: "string", description: "Its new name." } },
    required: ["project", "name"],
    run: async (context, input) => {
      const found = await project(context, input);
      const r = await routes();
      await call(context.userId, r.task.PATCH, { method: "PATCH", path: `/api/tensor/cloud/tasks/${found.id}`, params: { id: found.id }, body: { name: input.name } });
      return { renamed: found.name, to: input.name };
    },
  },
  {
    name: "project.archive",
    area: "projects",
    description: "Archive a project (put away, kept, can be brought back), or bring an archived one back (archived: false).",
    params: { project: PROJECT, archived: { type: "boolean", description: "Archive (true, default) or bring back (false)." } },
    required: ["project"],
    confirm: (input) => input.archived !== false,
    run: async (context, input) => {
      const found = await project(context, input, true);
      const archived = input.archived !== false;
      const r = await routes();
      await call(context.userId, r.task.PATCH, { method: "PATCH", path: `/api/tensor/cloud/tasks/${found.id}`, params: { id: found.id }, body: { archived } });
      return { project: found.name, archived };
    },
  },
  {
    name: "project.unpublish",
    area: "projects",
    description: "Take a project's live site down. A published app's live data goes with it.",
    params: { project: PROJECT },
    required: ["project"],
    confirm: true,
    run: async (context, input) => {
      const found = await project(context, input);
      const r = await routes();
      const done = await call(context.userId, r.deployment.DELETE, { method: "DELETE", path: `/api/tensor/cloud/tasks/${found.id}/deployment`, params: { id: found.id } });
      const remove = done.remove as { url?: string } | null;
      if (remove?.url) await fetch(remove.url, { method: "DELETE", cache: "no-store", signal: AbortSignal.timeout(15_000) }).catch(() => {});
      return { project: found.name, unpublished: true };
    },
  },
  {
    name: "project.delete",
    area: "projects",
    description: "Delete a project for good: its files, site and chats. Cannot be undone.",
    params: { project: PROJECT },
    required: ["project"],
    confirm: true,
    run: async (context, input) => {
      const found = await project(context, input, true);
      const r = await routes();
      await call(context.userId, r.task.DELETE, { method: "DELETE", path: `/api/tensor/cloud/tasks/${found.id}`, params: { id: found.id } });
      return { deleted: found.name };
    },
  },
  {
    name: "bots.list",
    area: "bots",
    description: "Their bots: each one's name, role and what it can do.",
    params: {},
    run: async (context) => {
      const r = await routes();
      const done = await call(context.userId, r.bots.GET, { method: "GET", path: "/api/tensor/bots" });
      return ((done.bots ?? []) as Array<Record<string, unknown>>).map((one) => ({ name: one.name, role: one.role, abilities: one.abilities }));
    },
  },
  {
    name: "bot.update",
    area: "bots",
    description: "Change one of their bots: its name, role or personality (how it talks and works). Yourself included.",
    params: {
      bot: { type: "string", description: "The bot, by name." },
      name: { type: "string", description: "A new name." },
      role: { type: "string", description: "A new role, a few words." },
      personality: { type: "string", description: "A new personality, in a few sentences." },
    },
    required: ["bot"],
    run: async (context, input) => {
      const found = await bot(context, input);
      const r = await routes();
      const body = Object.fromEntries(["name", "role", "personality"].filter((key) => typeof input[key] === "string").map((key) => [key, input[key]]));
      if (!Object.keys(body).length) throw new ActionError("Say what to change.");
      await call(context.userId, r.oneBot.PATCH, { method: "PATCH", path: `/api/tensor/bots/${found.id}`, params: { id: found.id }, body });
      return { bot: found.name, changed: Object.keys(body) };
    },
  },
  {
    name: "bot.delete",
    area: "bots",
    description: "Delete one of their bots for good: its computer, files, site, conversation and tasks. Cannot be undone.",
    params: { bot: { type: "string", description: "The bot, by name." } },
    required: ["bot"],
    confirm: true,
    run: async (context, input) => {
      const found = await bot(context, input);
      const r = await routes();
      await call(context.userId, r.oneBot.DELETE, { method: "DELETE", path: `/api/tensor/bots/${found.id}`, params: { id: found.id } });
      return { deleted: found.name };
    },
  },
  {
    name: "connections.list",
    area: "connections",
    description: "The apps they have connected to Tensor (Gmail, Slack, GitHub and the like).",
    params: {},
    run: async (context) => {
      const r = await routes();
      const done = await call(context.userId, r.connectors.GET, { method: "GET", path: "/api/tensor/connectors" });
      return ((done.connections ?? []) as Array<Record<string, unknown>>).map((one) => ({ id: one.id, app: one.name ?? one.connector ?? one.slug, status: one.status, account: one.account ?? undefined }));
    },
  },
  {
    name: "connection.start",
    area: "connections",
    description:
      "Connect an app for them (Gmail, Slack, Stripe, Paystack…), by its name. An app they sign in to gives back a link: send it to them to tap. An app that takes keys (an API key, a token) gives back what it needs: their app shows them a field for each above their message box, and the keys go straight to the app, never through this conversation; tell them in a line to fill them in there. Never ask them to type a key in a message.",
    params: { app: { type: "string", description: "The app, by name." } },
    required: ["app"],
    run: async (context, input) => {
      const asked = String(input.app ?? "").trim();
      const slugish = asked.toLowerCase().replace(/[^a-z0-9]+/g, "");
      const { data } = await context.admin
        .from("connectors")
        .select("slug, name")
        .eq("status", "active")
        .not("composio_toolkit", "is", null)
        .or(`slug.eq.${slugish},name.ilike.${asked.replace(/[%,()]/g, "")}`)
        .limit(5);
      const found = ((data ?? []) as Array<{ slug: string; name: string }>)[0];
      if (!found) throw new ActionError(`There is no app called "${asked}" to connect. connections.list shows theirs; the catalog may call it something else.`);
      const { tensorConnectorKeys } = await import("@/lib/tensor-connectors");
      const keys = await tensorConnectorKeys(context.admin, found.slug).catch(() => null);
      if (keys) return { app: found.name, needs_keys: keys };
      const r = await routes();
      const started = await call(context.userId, r.connectors.POST, {
        method: "POST",
        path: "/api/tensor/connectors",
        body: { connector: found.slug, site: "https://tensorade.app", path: "/chat" },
      });
      if (!started.authorize_url) return { app: found.name, connected: true };
      return { app: found.name, link: started.authorize_url, note: "Send them this link to sign in; it is connected once they have." };
    },
  },
  {
    name: "connection.disconnect",
    area: "connections",
    description: "Disconnect one of their connected apps (its id from connections.list).",
    params: { connection: { type: "string", description: "The connection's id." } },
    required: ["connection"],
    confirm: true,
    run: async (context, input) => {
      const id = String(input.connection ?? "").trim();
      if (!id) throw new ActionError("Say which connection.");
      const r = await routes();
      await call(context.userId, r.connector.DELETE, { method: "DELETE", path: `/api/tensor/connectors/${id}`, params: { connectionId: id } });
      return { disconnected: id };
    },
  },
  {
    name: "memory.list",
    area: "memory",
    description: "What Tensor remembers about them, each with its id, and whether memory is on.",
    params: {},
    run: async (context) => {
      const r = await routes();
      return call(context.userId, r.memory.GET, { method: "GET", path: "/api/tensor/memory" });
    },
  },
  {
    name: "memory.forget",
    area: "memory",
    description: "Forget one thing Tensor remembers about them (its id from memory.list).",
    params: { memory: { type: "string", description: "The memory's id." } },
    required: ["memory"],
    confirm: true,
    run: async (context, input) => {
      const r = await routes();
      await call(context.userId, r.memory.DELETE, { method: "DELETE", path: "/api/tensor/memory", query: { id: String(input.memory ?? "") } });
      return { forgotten: input.memory };
    },
  },
  {
    name: "memory.switch",
    area: "memory",
    description: "Turn Tensor's memory of them on or off.",
    params: { on: { type: "boolean", description: "On (true) or off (false)." } },
    required: ["on"],
    run: async (context, input) => {
      const r = await routes();
      return call(context.userId, r.memory.PATCH, { method: "PATCH", path: "/api/tensor/memory", body: { enabled: input.on === true } });
    },
  },
];

// ---------------------------------------------------------------------------------------------
// What the bot sees

/** The actions, for tensor_actions: optionally one area's. */
export function listActions(area?: string): Array<{ name: string; description: string; params: Record<string, Param>; required: string[]; asks_first: boolean }> {
  return ACTIONS.filter((action) => !area || action.area === area).map((action) => ({
    name: action.name,
    description: action.description,
    params: action.params,
    required: action.required ?? [],
    asks_first: action.confirm === true || typeof action.confirm === "function",
  }));
}

// A confirmation: the action and its input, in this conversation, waiting for a message of theirs
// newer than the one it was asked in.
type Pending = { action: string; input: Input; chat: string; after: string; exp: number };

function sealPending(pending: Pending, secret: string): string {
  const body = Buffer.from(JSON.stringify(pending)).toString("base64url");
  return `${body}.${createHmac("sha256", secret).update(`tensor-action-confirm.${body}`).digest("base64url")}`;
}

function openPending(token: string, secret: string): Pending | null {
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = createHmac("sha256", secret).update(`tensor-action-confirm.${body}`).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Pending;
  } catch {
    return null;
  }
}

async function latestFromThem(admin: Admin, chatId: string): Promise<string | null> {
  const { data } = await admin.from("tensor_chat_messages").select("id").eq("chat_id", chatId).eq("role", "user").order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

/**
 * Does one action for them (tensor_do), in a conversation: done, refused, or, for one that asks
 * first, a confirmation to use once they have said yes in a later message.
 */
export async function doAction(
  admin: Admin,
  userId: string,
  chatId: string,
  request: { action?: unknown; input?: unknown; confirm?: unknown },
): Promise<Record<string, unknown>> {
  const cloud = readTensorCloudConfig();
  if (!cloud) return { error: "Tensor on the web is not available just now." };
  let name = typeof request.action === "string" ? request.action.trim() : "";
  let input: Input = request.input && typeof request.input === "object" ? (request.input as Input) : {};

  // A confirmation coming back: the action it was for, once they have written since.
  if (typeof request.confirm === "string" && request.confirm) {
    const pending = openPending(request.confirm, cloud.taskTokenSecret);
    if (!pending || pending.chat !== chatId || pending.exp < Date.now()) return { error: "That confirmation does not hold (it is old, or for something else). Ask them again." };
    if ((await latestFromThem(admin, chatId)) === pending.after) return { error: "They have not answered yet. Ask them, and do it only once they say yes." };
    name = pending.action;
    input = pending.input;
    const action = ACTIONS.find((one) => one.name === name);
    if (!action) return { error: "That action is gone." };
    return perform(action, { admin, userId }, input);
  }

  const action = ACTIONS.find((one) => one.name === name);
  if (!action) return { error: `There is no action called "${name}". tensor_actions lists them.` };
  const missing = (action.required ?? []).filter((key) => input[key] === undefined || input[key] === "");
  if (missing.length) return { error: `It needs ${missing.join(", ")}.` };
  const asks = typeof action.confirm === "function" ? action.confirm(input) : action.confirm === true;
  if (asks) {
    const after = (await latestFromThem(admin, chatId)) ?? "";
    return {
      asks_first: true,
      confirm: sealPending({ action: name, input, chat: chatId, after, exp: Date.now() + 30 * 60_000 }, cloud.taskTokenSecret),
      note: "Not done yet: this one waits for their yes. Ask them plainly, saying what it will do. When they say yes in their next message, call tensor_do with only this confirm.",
    };
  }
  return perform(action, { admin, userId }, input);
}

async function perform(action: Action, context: Context, input: Input): Promise<Record<string, unknown>> {
  try {
    const result = await action.run(context, input);
    const text = JSON.stringify(result ?? null);
    return { done: action.name, result: text.length > 12_000 ? `${text.slice(0, 12_000)}…` : result };
  } catch (error) {
    if (error instanceof ActionError) return { error: error.message };
    console.error(`[Tensor Actions] ${action.name} failed`, error);
    return { error: "That could not be done just now." };
  }
}
