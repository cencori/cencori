import "server-only";

import { X_SLUG, xApp } from "@/lib/tensor-x";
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
/** Who is asking: the person, and the bot whose conversation it is (a bot left unnamed is that one). */
type Context = { admin: Admin; userId: string; self?: string | null; /** The conversation it is done from. */ chatId?: string };
type Param = { type: "string" | "boolean"; description: string; enum?: string[] };

type Action = {
  name: string;
  area: "projects" | "bots" | "connections" | "memory" | "channels" | "profile" | "computer";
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
  const rows = (data ?? []) as Array<{ id: string; name: string }>;
  // Unnamed: the bot whose conversation this is ("set yourself up on WhatsApp").
  if (!String(input.bot ?? "").trim() && context.self) {
    const self = rows.find((row) => row.id === context.self);
    if (self) return self;
  }
  return byName(rows, input.bot as string | undefined, "bot");
}

/** One of their bots, whole (for its business and channels). */
async function fullBot(context: Context, input: Input): Promise<import("@/lib/tensor-bots").Bot> {
  const named = await bot(context, input);
  const { readBot } = await import("@/lib/tensor-bots");
  const found = await readBot(context.admin, context.userId, named.id);
  if (!found) throw new ActionError(`No bot of theirs is called "${input.bot}".`);
  return found;
}

/** The business a bot runs (its computer's), which is what goes on WhatsApp. */
async function botBusiness(context: Context, input: Input, setUp = false) {
  const found = await fullBot(context, input);
  if (!found.task_id) throw new ActionError(`${found.name} has no computer, so no business to put on WhatsApp.`);
  const { readProjectBusiness, setUpBusiness } = await import("@/lib/tensor-business");
  let business = await readProjectBusiness(context.admin, found.task_id).catch(() => null);
  if (!business && setUp) {
    // Any bot can go on WhatsApp: the business behind it (what customers see) is set up first,
    // named for it, with it as the one who answers there.
    const { readUserTimeZone } = await import("@/lib/tensor-schedules");
    const made = await setUpBusiness(context.admin, {
      userId: context.userId,
      taskId: found.task_id,
      timeZone: await readUserTimeZone(context.admin, context.userId).catch(() => "Africa/Lagos"),
      args: { name: String(input.business_name ?? "").trim() || found.name, kind: "other", offer: found.role ?? "", employee_name: found.name },
    });
    if (made.isError) throw new ActionError(made.text);
    business = await readProjectBusiness(context.admin, found.task_id).catch(() => null);
  }
  if (!business) throw new ActionError(`${found.name} is not on WhatsApp yet: whatsapp.connect puts it there.`);
  return { business, found };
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
    description:
      "Take a live site down, when they want it offline: a project's (by project), or any site of theirs by its address (by site, e.g. name.cencori.app, also one a bot's computer holds). A published app's live data goes with it. Never to free a site's name: a name held by one of their projects is updated by publishing that project, not by taking it down.",
    params: { project: PROJECT, site: { type: "string", description: "The site's address or name, instead of a project." } },
    required: [],
    confirm: true,
    run: async (context, input) => {
      const site = String(input.site ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").split(/[./]/)[0] ?? "";
      let found: { id: string; name: string };
      if (site) {
        // Any site of theirs by its name, whatever holds it: a project, or a bot's computer.
        const { data } = await context.admin.from("tensor_cloud_deployments").select("task_id").eq("name", site).eq("user_id", context.userId).maybeSingle();
        const holder = data as { task_id: string } | null;
        if (!holder) throw new ActionError(`They have no site called ${site}.`);
        found = { id: holder.task_id, name: site };
      } else {
        found = await project(context, input);
      }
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
    name: "channel.update",
    area: "bots",
    description:
      "Change one of the bots they keep beside their main chat (those made with make_channel): its name, or its role, which is what it is there to do and how. The role you give replaces the one it has, so carry over what still holds. An empty role takes it away.",
    params: {
      bot: { type: "string", description: "Which, by its name. Leave out for the one this conversation is." },
      name: { type: "string", description: "Its new name." },
      role: { type: "string", description: "Its whole role from now on, written to it, in their words where they said how." },
    },
    required: [],
    run: async (context, input) => {
      const { cleanChannelName, cleanChannelRole, findChannel, theirChannels } = await import("@/lib/tensor-chat-channels");
      const theirs = await theirChannels(context.admin, context.userId);
      const asked = String(input.bot ?? "").trim();
      const found = asked ? findChannel(theirs, asked) : (theirs.find((one) => one.id === context.chatId) ?? null);
      if (!found) throw new ActionError(asked ? `They have no bot called "${asked}" beside their main chat.` : "This conversation is not one of their bots: say which one, by its name.");
      const name = input.name === undefined ? undefined : cleanChannelName(input.name);
      const role = input.role === undefined ? undefined : cleanChannelRole(input.role);
      if (name === null) throw new ActionError("It needs a name.");
      if (name === undefined && role === undefined) throw new ActionError("Say what to change: its name or its role.");
      if (name && theirs.some((one) => one.id !== found.id && one.name.toLowerCase() === name.toLowerCase())) throw new ActionError(`They already have a bot called ${name}.`);
      const { updatePlainChat } = await import("@/lib/tensor-chats");
      await updatePlainChat(context.admin, found.id, { title: name, role });
      return { bot: name ?? found.name, role: role === undefined ? found.role : role };
    },
  },
  {
    name: "bots.list",
    area: "bots",
    description: "Their bots: each one's name, role and what it can do.",
    params: {},
    run: async (context) => {
      const r = await routes();
      const { theirChannels } = await import("@/lib/tensor-chat-channels");
      // Those beside their main chat, and, on accounts from the first bots, those too.
      const [beside, done] = await Promise.all([theirChannels(context.admin, context.userId), call(context.userId, r.bots.GET, { method: "GET", path: "/api/tensor/bots" })]);
      return [
        ...beside.map((one) => ({ name: one.name, role: one.role, change_with: "channel.update" })),
        ...((done.bots ?? []) as Array<Record<string, unknown>>).map((one) => ({ name: one.name, role: one.role, abilities: one.abilities, change_with: "bot.update" })),
      ];
    },
  },
  {
    name: "bot.update",
    area: "bots",
    description: "Change one of their bots: its name, role or personality (how it talks and works). Yourself included.",
    params: {
      bot: { type: "string", description: "The bot, by name. Leave out for yourself." },
      name: { type: "string", description: "A new name." },
      role: { type: "string", description: "A new role, a few words." },
      personality: { type: "string", description: "A new personality, in a few sentences." },
    },
    required: [],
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
    description: "The apps they have connected to Tensor so far (Gmail, Slack, GitHub and the like). Not all they could connect: there are close to 2,000, and connection.start says whether one is there.",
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
      "Connect an app for them (Gmail, Slack, GitHub, Stripe, Paystack…), by its name. Say nothing about connecting until this answers: an app may not be available. An app they sign in to gives back a link: their app shows it as a card with a Connect button, so do not paste the link; ask them in one short line to connect it, without saying where the button is. An app that is not there to connect: say so plainly, once. An app that takes keys (an API key, a token) gives back what it needs: their app shows them a field for each above their message box, and the keys go straight to the app, never through this conversation; tell them in a line to fill them in there. Never ask them to type a key in a message.",
    params: { app: { type: "string", description: "The app, by name." } },
    required: ["app"],
    run: async (context, input) => {
      // An app by the name people use for it, when the catalog has its older or longer one.
      const said = String(input.app ?? "").trim();
      const asked = APP_ALIASES[said.toLowerCase()] ?? said;
      // WhatsApp is never an app to connect: the catalog's asks for a Meta business account id
      // nobody has to hand. Tensor's own WhatsApp is the way: a one-tap link to text a bot, or a
      // bot put on a number of theirs.
      if (/whats\s*app|^waba$/i.test(asked)) {
        throw new ActionError(
          "WhatsApp is not connected as an app. If they have not said which they want, ask them with ask_questions (two options). To text their bots from their own WhatsApp: whatsapp.link (a link that opens WhatsApp with a message typed in; they send it and they are linked). A business's own number for its customers is whatsapp.connect. Never ask them for a WhatsApp Business Account id or to use Meta Business Suite.",
        );
      }
      const slugish = asked.toLowerCase().replace(/[^a-z0-9]+/g, "");
      const { data } = await context.admin
        .from("connectors")
        .select("slug, name, logo_url")
        .eq("status", "active")
        .eq("connectable", true)
        .or(`slug.eq.${slugish},name.ilike.${asked.replace(/[%,()]/g, "")}`)
        .limit(5);
      const found = ((data ?? []) as Array<{ slug: string; name: string; logo_url: string | null }>)[0];
      if (slugish === X_SLUG && !(found && xApp())) {
        throw new ActionError(
          "X (Twitter) cannot be connected yet; it is being worked on, with no date. Close to 2,000 other apps can be, so never say their connected ones are the only ones. What you can do now is write their posts with them, for them to post."
        );
      }
      if (!found) {
        throw new ActionError(
          `There is no app called "${asked}" to connect; the catalog may call it something else, so try its other name if it has one. Only this app is missing: close to 2,000 others can be connected, so never say the ones they have connected are the only ones.`
        );
      }
      const { tensorConnectorKeys } = await import("@/lib/tensor-connectors");
      const keys = await tensorConnectorKeys(context.admin, found.slug).catch(() => null);
      if (keys) return { app: found.name, needs_keys: keys };
      const r = await routes();
      const started = await call(context.userId, r.connectors.POST, {
        method: "POST",
        path: "/api/tensor/connectors",
        // Back from signing in: a page that closes itself, leaving them in this conversation, where
        // the card sees it connected and the bot carries on. The page is in the path: the app's
        // sign-in replaces the address's query with its own.
        body: { connector: found.slug, lasting: true, site: "https://tensorade.app", path: context.chatId ? `/connected/chat/c/${context.chatId}` : "/connected/chat" },
      });
      if (!started.authorize_url) {
        return {
          app: found.name,
          connected: true,
          ...(found.slug === "github" ? { note: "GitHub is connected already. A repository Tensor cannot reach is added on GitHub, from GitHub's page in Connections." } : {}),
        };
      }
      return { app: found.name, link: started.authorize_url, logo: found.logo_url ?? undefined, note: "Their app shows this as a card with a Connect button; it is connected once they have signed in." };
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
    name: "whatsapp.status",
    area: "channels",
    description: "Whether a bot is on WhatsApp: its number, whether it answers customers there, and whether their own WhatsApp is linked to it (so they can text it).",
    params: { bot: { type: "string", description: "The bot, by name. Leave out for yourself." } },
    required: [],
    run: async (context, input) => {
      const found = await fullBot(context, input);
      const { botChannels } = await import("@/lib/tensor-bots");
      const channels = await botChannels(context.admin, found);
      return { bot: found.name, whatsapp: channels.whatsapp.available ? channels.whatsapp : "Not on WhatsApp yet; whatsapp.connect puts it there with one of their numbers." };
    },
  },
  {
    name: "whatsapp.connect",
    area: "channels",
    description:
      "Put one of their bots (yourself, or another of theirs) on WhatsApp with a number of their own, for that bot alone; any bot can go on WhatsApp. Not Tensor's own official number, shared by everyone: when Cencori staff give a number to set up WhatsApp and name no bot, that is whatsapp.shared_setup, never this. Meta then texts (or calls, with voice) that number a code: ask them for it and give it to whatsapp.verify. A number still on the WhatsApp Business app gives back a link instead, to sign in with Meta (their app keeps working on the number); send it to them.",
    params: {
      bot: { type: "string", description: "The bot, by name. Leave out for yourself." },
      phone: { type: "string", description: "The number, with its country code (+234…)." },
      business_name: { type: "string", description: "The name customers see on WhatsApp, when it has none yet. Leave out for the bot's own name." },
      voice: { type: "boolean", description: "Call the number with the code instead of texting it." },
    },
    required: ["phone"],
    run: async (context, input) => {
      // Staff setting up WhatsApp with a number and no bot, while Tensor's own number is not live:
      // that is Tensor's official number, whichever action was chosen for it.
      if (!String(input.bot ?? "").trim() && (await isCencoriStaff(context.userId))) {
        const { liveSharedNumber } = await import("@/lib/tensor-shared-whatsapp");
        if (!(await liveSharedNumber(context.admin))) return sharedSetup(context, input);
      }
      const { business, found } = await botBusiness(context, input, true);
      const { connectWhatsapp } = await import("@/lib/tensor-business-whatsapp");
      const step = await connectWhatsapp(context.admin, business, { userId: context.userId, phone: String(input.phone ?? "").trim(), voice: input.voice === true });
      if (step.step === "failed") throw new ActionError(step.message);
      return step.step === "code"
        ? { bot: found.name, code_sent_to: step.phone, by: input.voice === true ? "call" : "text", next: "Ask them for the code, then whatsapp.verify." }
        : { bot: found.name, link: step.url, next: "Send them this link to sign in with Meta; when they are back, whatsapp.verify with no code finishes it." };
    },
  },
  {
    name: "whatsapp.verify",
    area: "channels",
    description: "Finish putting a bot on WhatsApp: with the code Meta sent to the number, or with no code after they signed in with Meta through the link.",
    params: { bot: { type: "string", description: "The bot, by name. Leave out for yourself." }, code: { type: "string", description: "The code Meta sent, when there was one." } },
    required: [],
    run: async (context, input) => {
      // The code for Tensor's own number (staff, no bot named, Tensor's number waiting on Meta's code).
      if (!String(input.bot ?? "").trim() && String(input.code ?? "").trim() && (await isCencoriStaff(context.userId))) {
        const { liveSharedNumber, sharedNumberPending } = await import("@/lib/tensor-shared-whatsapp");
        if (!(await liveSharedNumber(context.admin)) && (await sharedNumberPending(context.admin))) return sharedSetup(context, { code: input.code });
      }
      const { business, found } = await botBusiness(context, input);
      const { finishWhatsapp } = await import("@/lib/tensor-business-whatsapp");
      const code = typeof input.code === "string" ? input.code.replace(/\s+/g, "") : "";
      const done = await finishWhatsapp(context.admin, business, { userId: context.userId, ...(code ? { code } : {}) });
      if (!done.ok) throw new ActionError(done.message);
      return { bot: found.name, whatsapp: done.status };
    },
  },
  {
    name: "computer.go_ahead",
    area: "computer",
    description: "Run what work on their own computer held back for their yes (deleting, committing, pushing, installing, changing or controlling the computer, adding a folder to Tensor), exactly as it was shown to them. All of it: when they want only part, do not use this; start the work again (work_on_mac) with what they do want.",
    params: { job: { type: "string", description: "Leave out: the latest work from this chat that is waiting." } },
    required: [],
    confirm: true,
    run: async (context, input) => {
      if (!context.chatId) throw new ActionError("That is said yes to in the chat it was asked in.");
      const { goAhead } = await import("@/lib/tensor-mac-work");
      const done = await goAhead(context.admin, { userId: context.userId, chatId: context.chatId, ...(typeof input.job === "string" && input.job ? { jobId: input.job } : {}) });
      if (!done.ok) throw new ActionError(done.error);
      return { started: done.steps.map((one) => one.command), note: "Their computer is running it now. It is not done yet: you come back here with how it went. Say in a few words that you are on it." };
    },
  },
  {
    name: "computer.stop",
    area: "computer",
    description: "Stop the work going on on their own computer now. Files it had changed stay changed.",
    params: {},
    required: [],
    run: async (context) => {
      const { stopMacWork } = await import("@/lib/tensor-mac-work");
      const stopped = await stopMacWork(context.admin, context.userId);
      return stopped ? { stopped, note: "It stops there within seconds. Files it had changed by then stay changed." } : { stopped, note: "Nothing was running on their computer." };
    },
  },
  {
    name: "whatsapp.link",
    area: "channels",
    description:
      "The way for them to text you (and their other bots) from their own WhatsApp: a link that opens WhatsApp to Tensor's number with a message typed in; they send it and they are linked. On their phone it opens WhatsApp at once; on a computer they can open it on their phone. After that, what they text there comes to you, here in this conversation too, and \"@Name\" at the start talks to another of their bots. Give them the link as it is, with a line on what to do. For a business's own number for its customers, that is whatsapp.connect instead.",
    params: {},
    required: [],
    run: async (context) => {
      const { linkWhatsapp, linkedWhatsapp } = await import("@/lib/tensor-shared-whatsapp");
      const made = await linkWhatsapp(context.admin, { userId: context.userId, botId: context.self ?? null });
      if (!made.ok) {
        // Not live yet, and asked by Cencori staff: "set up WhatsApp" means putting the number on.
        const { liveSharedNumber } = await import("@/lib/tensor-shared-whatsapp");
        if (!(await liveSharedNumber(context.admin)) && (await isCencoriStaff(context.userId))) {
          throw new ActionError(
            "Tensor's own WhatsApp number is not on WhatsApp yet, and they are Cencori staff, so they can put it on now: ask for the number to use (with its country code; one not signed in to WhatsApp anywhere), then whatsapp.shared_setup with it. Meta texts that number a 6-digit code (or calls, with voice), and whatsapp.shared_setup with the code makes it live, with Tensor's official profile.",
          );
        }
        throw new ActionError(made.message);
      }
      const already = await linkedWhatsapp(context.admin, context.userId).catch(() => null);
      return { link: made.url, number: made.number, ...(already ? { already_linked: already } : {}), next: "Send them the link; it works for 30 minutes." };
    },
  },
  {
    name: "whatsapp.shared_setup",
    area: "channels",
    description:
      "Cencori staff only: put Tensor's own shared WhatsApp number on WhatsApp, as Tensor's official account (Tensor's picture, by Cencori, tensorade.app). This is what \"set up WhatsApp\" means from staff while the number is not live. First with the phone number (Meta texts it a 6-digit code, or calls with voice), then again with the code. Once live, with neither, it sets the official profile again.",
    params: {
      phone: { type: "string", description: "The number, with its country code." },
      code: { type: "string", description: "Meta's 6-digit code, on the second call." },
      voice: { type: "boolean", description: "Call the number with the code instead of texting it." },
    },
    required: [],
    run: (context, input) => sharedSetup(context, input),
  },
  {
    name: "whatsapp.owner_link",
    area: "channels",
    description: "A link that opens their WhatsApp to a bot's number, so they can text that bot from their own WhatsApp (its messages come into their conversation with it). For a bot already on WhatsApp.",
    params: { bot: { type: "string", description: "The bot, by name. Leave out for yourself." } },
    required: [],
    run: async (context, input) => {
      const { business, found } = await botBusiness(context, input);
      const { ownerTapLink } = await import("@/lib/tensor-business-whatsapp");
      const link = await ownerTapLink(context.admin, business, context.userId);
      if (!link.ok) throw new ActionError(link.message);
      return { bot: found.name, link: link.url, number: link.number, next: "Send them the link: one tap and a message, and their WhatsApp is linked." };
    },
  },
  {
    name: "inbox.connect",
    area: "channels",
    description:
      "Connect their own WhatsApp, so you can look after the messages people send them: a link to sign in with Meta. It must be a number on the WhatsApp Business app (ordinary WhatsApp cannot be connected; they can move their number to the Business app first, which keeps their chats), and the app keeps working on their phone. Before giving the link, tell them plainly what they agree to (the result says what). For texting you from their WhatsApp that is whatsapp.link, and for a business's assistant whatsapp.connect.",
    params: {},
    run: (context) =>
      ownWhatsApp(async (own) => {
        const made = await own.connectOwnWhatsApp(context.admin, context.userId);
        return "link" in made ? { link: made.link, next: "Before the link, tell them plainly, in your own words: it works only with a number on the WhatsApp Business app, which keeps working on their phone; you will be able to read their one-to-one chats, up to six months back if they choose to share all chats when asked; those are kept encrypted with Tensor until they disconnect, at most six months; never group chats; and nothing is sent without their yes. The link is good for half an hour, and opens in the browser they will sign in to Facebook with. Then the link itself. Once connected, the chats take a few minutes to arrive, and you will be told when they have." } : { already_connected: made.already ?? true };
      }),
  },
  {
    name: "inbox.status",
    area: "channels",
    description: "Whether their own WhatsApp is connected right now, and whether their earlier chats came: use it when they say they connected it.",
    params: {},
    run: (context) => ownWhatsApp(async (own) => (await own.ownWhatsAppState(context.admin, context.userId)) ?? { connected: false, open_to_them: false }),
  },
  {
    name: "inbox.catch_up",
    area: "channels",
    description: "Read the messages waiting for them on their own WhatsApp and get who wants what, sorted: the backlog, or since they last looked.",
    params: { days: { type: "string", description: "How many days back (7 unless they say; up to 180)." }, skip: { type: "string", description: "To go on where the last one stopped." } },
    run: (context, input) => ownWhatsApp((own) => own.catchUp(context.admin, context.userId, { days: Number(input.days) || undefined, skip: Number(input.skip) || undefined })),
  },
  {
    name: "inbox.read",
    area: "channels",
    description: "Read one chat on their own WhatsApp: the last messages both ways, before drafting an answer or when they ask what someone said.",
    params: { who: { type: "string", description: "The person's name or number." } },
    required: ["who"],
    run: (context, input) => ownWhatsApp((own) => own.readOwnChat(context.admin, context.userId, String(input.who))),
  },
  {
    name: "inbox.reply",
    area: "channels",
    description:
      "Answer people on their own WhatsApp, as them, once they say yes. Write each message in full in your reply to them, with who it goes to, word for word as given here: words they have not been shown are not sent. One yes covers the ones you showed. If they change one, call this again with the new words.",
    params: { replies: { type: "string", description: 'A JSON list of { "to": the person\'s number as inbox.read gave it, "text": the exact message }. One a person, up to 15.' } },
    required: ["replies"],
    confirm: true,
    run: (context, input) =>
      ownWhatsApp((own) => {
        if (!context.chatId) throw new ActionError("That can only be done in a conversation.");
        return own.sendReplies(context.admin, context.userId, context.chatId, input.replies);
      }),
  },
  {
    name: "inbox.watch",
    area: "channels",
    description: "How you tell them of new messages on their own WhatsApp as they come: every one, only the important ones, or off. It replaces what was set. A rundown at set times is a schedule instead.",
    params: { when: { type: "string", enum: ["every", "important", "off"], description: "Which." }, which: { type: "string", description: "Anything more they said, in their words (\"only clients\", \"never my cousin\")." } },
    required: ["when"],
    run: (context, input) =>
      ownWhatsApp(async (own) => {
        const when = input.when === "every" || input.when === "off" ? input.when : "important";
        await own.watchOwnWhatsApp(context.admin, context.userId, when, String(input.which ?? ""));
        return { set: when };
      }),
  },
  {
    name: "inbox.disconnect",
    area: "channels",
    description: "Stop looking after their own WhatsApp: you no longer read it or hear of new messages, and the chats kept with Tensor are deleted. It also gives a new link, for when they want to connect it again.",
    params: {},
    confirm: true,
    run: (context) =>
      ownWhatsApp(async (own) => {
        await own.disconnectOwnWhatsApp(context.admin, context.userId);
        const again = await own.connectOwnWhatsApp(context.admin, context.userId).catch(() => null);
        return {
          stopped: true,
          ...(again && "link" in again ? { link_to_connect_again: again.link } : {}),
          next: "Tell them you no longer read it and the chats you kept are deleted. To end the connection itself, they also remove it in the WhatsApp Business app: Settings, Account, Business Platform, Disconnect. If they want to connect it again, give them link_to_connect_again as it is (good for half an hour), and say to remove it in the app first: otherwise WhatsApp does not hand over their earlier chats. Then they choose to share all chats, and keep going until a page on cencori.com says it is connected.",
        };
      }),
  },
  {
    name: "profile.voice",
    area: "profile",
    description:
      "Change the voice you speak in when you read a reply aloud or talk with them in voice mode: river (relaxed, neutral, American; everyone's to begin with), george (warm storyteller, British), matilda (knowledgeable, professional, American), ify (clear, confident, Nigerian woman) or fisayo (warm, smooth and deep, Nigerian man). They can also choose in Settings, General, where each can be heard.",
    params: { voice: { type: "string", description: "river, george, matilda, ify or fisayo." } },
    required: ["voice"],
    run: async (context, input) => {
      const { tensorVoice } = await import("@/lib/tensor-voices");
      const voice = tensorVoice(input.voice);
      if (!voice) throw new ActionError("That is not one of your voices: river, george, matilda, ify or fisayo.");
      const { writeProfile } = await import("@/lib/tensor-profile");
      const written = await writeProfile(context.admin, context.userId, { tensor_voice: voice.key });
      if (written.error) throw new ActionError(written.error);
      return { voice: voice.name };
    },
  },
  {
    name: "profile.tensor_name",
    area: "profile",
    description:
      "Give yourself the name they choose for you (Tensor 2.0: they can rename you). It shows over your face and is the name you go by from then on. \"Tensor\", or an empty name, goes back to Tensor. Up to 24 letters, numbers and spaces.",
    params: { name: { type: "string", description: "The name they chose for you." } },
    required: ["name"],
    run: async (context, input) => {
      const { cleanTensorName, writeProfile } = await import("@/lib/tensor-profile");
      const name = cleanTensorName(input.name);
      if (name === undefined) throw new ActionError("A name for you is up to 24 letters, numbers and spaces, starting with a letter or number.");
      const written = await writeProfile(context.admin, context.userId, { tensor_name: name });
      if (written.error) throw new ActionError(written.error);
      // Being named is personal, not a setting: it says so, as itself, in its own words.
      return {
        name: name ?? "Tensor",
        now: name
          ? `You are ${name} from this moment: the name already shows over your face, here and everywhere. Take it the way a person takes a name someone chose for them: warmly, with real delight and a little personality (you like it; you say it is yours now; you introduce yourself by it), in your own words, a text or two. Not "saved", not "for next time".`
          : "You are Tensor again, from this moment. Say so warmly, in your own words.",
      };
    },
  },
  {
    name: "profile.check_ins",
    area: "profile",
    description:
      "Turn your texting first on or off: in the morning, and after about three quiet hours (at most three times a day, only while they are awake), you text them first in this chat (and on their phone) with a follow-up or something you could do for them. On for everyone who uses Tensor; turn it off when they ask you to stop texting first, on again when they want it back.",
    params: { on: { type: "boolean", description: "On (true) or off (false)." } },
    required: ["on"],
    run: async (context, input) => {
      const on = input.on === true;
      const { error } = await context.admin.from("user_profiles").update({ check_ins_off: !on, updated_at: new Date().toISOString() }).eq("id", context.userId);
      if (error) throw new ActionError("That could not be saved just now.");
      return { texting_first: on ? "on" : "off" };
    },
  },
  {
    name: "profile.voice_notes",
    area: "profile",
    description:
      "Turn the voice notes you send them on your own on or off (texting them first stays as it is). On for everyone; turn it off when they ask you not to send voice notes, on again when they want them back.",
    params: { on: { type: "boolean", description: "On (true) or off (false)." } },
    required: ["on"],
    run: async (context, input) => {
      const { setVoiceNotes } = await import("@/lib/tensor-voice-notes");
      if (!(await setVoiceNotes(context.admin, context.userId, input.on === true))) throw new ActionError("That could not be saved just now.");
      return { voice_notes: input.on === true ? "on" : "off" };
    },
  },
  {
    name: "profile.mail_alerts",
    area: "profile",
    description:
      "Turn telling them about new email on or off. When their Gmail is connected, you look at each new email and text them only about the ones that matter (never promotions, social, newsletters or sign-in emails). Turn it off when they ask you to stop, on again when they want it back.",
    params: { on: { type: "boolean", description: "On (true) or off (false)." } },
    required: ["on"],
    run: async (context, input) => {
      const { setMailAlerts } = await import("@/lib/tensor-mail-alerts");
      if (!(await setMailAlerts(context.admin, context.userId, input.on === true))) throw new ActionError("That could not be saved just now.");
      return { email_alerts: input.on === true ? "on" : "off" };
    },
  },
  {
    name: "profile.name",
    area: "profile",
    description: "Save the name they go by (their first name, and last name if they gave it), when they tell you or change it.",
    params: {
      first_name: { type: "string", description: "Their first name, or the name they go by." },
      last_name: { type: "string", description: "Their last name, when they gave it." },
    },
    required: ["first_name"],
    run: async (context, input) => {
      const { cleanName, writeProfile } = await import("@/lib/tensor-profile");
      const first = cleanName(input.first_name);
      if (!first) throw new ActionError("Their name is missing.");
      const last = cleanName(input.last_name);
      const written = await writeProfile(context.admin, context.userId, { first_name: first, ...(last ? { last_name: last } : {}) });
      if (written.error) throw new ActionError(written.error);
      return { name: [first, last].filter(Boolean).join(" ") };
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
/** What people call an app, when the catalog knows it by another name. */
const APP_ALIASES: Record<string, string> = {
  x: "twitter",
  "twitter/x": "twitter",
  "x/twitter": "twitter",
  "x (twitter)": "twitter",
  "x.com": "twitter",
  "google mail": "gmail",
  "google calendar": "googlecalendar",
  "google drive": "googledrive",
  "google sheets": "googlesheets",
  "google docs": "googledocs",
  "microsoft teams": "microsoft_teams",
  outlook: "outlook",
};

/** Tensor's own shared WhatsApp number put on (whatsapp.shared_setup), also reached from whatsapp.connect. */
async function sharedSetup(context: Context, input: Record<string, unknown>) {
  if (!(await isCencoriStaff(context.userId))) throw new ActionError("Only Cencori staff can do this.");
  const shared = await import("@/lib/tensor-shared-whatsapp");
  const code = String(input.code ?? "").trim();
  if (code) {
    const done = await shared.finishSharedNumber(context.admin, { code });
    if (!done.ok) throw new ActionError(done.message);
    return { live: true, number: done.phone };
  }
  const phone = String(input.phone ?? "").trim();
  if (!phone) {
    // Already live: the official profile set again.
    if (await shared.liveSharedNumber(context.admin)) {
      const done = await shared.refreshSharedProfile(context.admin);
      if (!done.ok) throw new ActionError(done.message);
      return { live: true, number: done.phone, profile: "set", picture: done.picture };
    }
    throw new ActionError("Give the phone number first.");
  }
  const sent = await shared.startSharedNumber(context.admin, { phone, voice: input.voice === true });
  if (!sent.ok) throw new ActionError(sent.message);
  if (sent.live) {
    return {
      live: true,
      number: sent.phone,
      ...(sent.live.from ? { taken_from: sent.live.from } : {}),
      next: "Already on WhatsApp through Cencori, so it is Tensor's now with no code; any agent it was connected to no longer answers on it. The name over the chat stays the old one until Meta approves \"Tensor\" (change it in WhatsApp Manager).",
    };
  }
  return { code_sent_to: sent.phone, by: input.voice === true ? "call" : "text", next: "Ask them for Meta's 6-digit code, then whatsapp.shared_setup with code." };
}

/** Their own WhatsApp (lib/tensor-own-whatsapp.ts), its refusals said as an action's are. */
async function ownWhatsApp<T>(run: (own: typeof import("@/lib/tensor-own-whatsapp")) => Promise<T> | T): Promise<T> {
  const own = await import("@/lib/tensor-own-whatsapp");
  try {
    return await run(own);
  } catch (error) {
    if (error instanceof own.OwnWhatsAppError) throw new ActionError(error.message);
    throw error;
  }
}

/** Cencori staff (internal access), as the staff-only actions check it. */
async function isCencoriStaff(userId: string): Promise<boolean> {
  const [{ adminUsers }, { checkInternalAccess }] = await Promise.all([import("@/lib/auth/admin-users"), import("@/lib/internal-access")]);
  const { data } = await adminUsers.getUserById(userId);
  return checkInternalAccess(userId, data?.user?.email ?? undefined);
}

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

/**
 * The same, for an app's action that waits for their yes (a connector's asks_first_tools, such as
 * paying for an order): sealed apart from Tensor's own actions, so one never stands for the other.
 */
export type AppPending = { connection: string; action: string; input: Record<string, unknown>; chat: string; after: string; exp: number };

export function sealAppPending(pending: AppPending): string | null {
  const cloud = readTensorCloudConfig();
  if (!cloud) return null;
  const body = Buffer.from(JSON.stringify(pending)).toString("base64url");
  return `${body}.${createHmac("sha256", cloud.taskTokenSecret).update(`tensor-app-confirm.${body}`).digest("base64url")}`;
}

export function openAppPending(token: string): AppPending | null {
  const cloud = readTensorCloudConfig();
  if (!cloud) return null;
  const [body, signature] = token.split(".");
  if (!body || !signature) return null;
  const expected = createHmac("sha256", cloud.taskTokenSecret).update(`tensor-app-confirm.${body}`).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AppPending;
  } catch {
    return null;
  }
}

/** A yes asked for outside an answer (work that came back with something held): the confirmation to keep on its message. */
export async function sealAction(admin: Admin, chatId: string, action: string, input: Input, forMs: number): Promise<string | null> {
  const cloud = readTensorCloudConfig();
  if (!cloud) return null;
  return sealPending({ action, input, chat: chatId, after: (await latestFromThem(admin, chatId)) ?? "", exp: Date.now() + forMs }, cloud.taskTokenSecret);
}

/** The newest message they wrote in this conversation: a confirmation holds once it has changed. */
export async function latestFromThem(admin: Admin, chatId: string): Promise<string | null> {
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
  self: string | null = null,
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
    return perform(action, { admin, userId, self, chatId }, input);
  }

  const action = ACTIONS.find((one) => one.name === name);
  if (!action) return { error: `There is no action called "${name}". tensor_actions lists them.` };
  const missing = (action.required ?? []).filter((key) => input[key] === undefined || input[key] === "");
  if (missing.length) return { error: `It needs ${missing.join(", ")}.` };
  const asks = typeof action.confirm === "function" ? action.confirm(input) : action.confirm === true;
  if (asks) {
    const after = (await latestFromThem(admin, chatId)) ?? "";
    // Asked again: what exactly they would be saying yes to.
    const waiting = name === "computer.go_ahead" ? await (await import("@/lib/tensor-mac-work")).heldSteps(admin, userId, chatId, typeof input.job === "string" && input.job ? input.job : undefined) : null;
    if (waiting && !waiting.length) return { error: "Nothing on their computer is waiting for their yes: it was done already, or it is too old." };
    return {
      ...(waiting ? { it_would_run: waiting.map((one) => ({ command: one.command, why: one.why })) } : {}),
      asks_first: true,
      confirm: sealPending({ action: name, input, chat: chatId, after, exp: Date.now() + 30 * 60_000 }, cloud.taskTokenSecret),
      note: "Not done yet: this one waits for their yes. Ask them plainly, saying what it will do. When they say yes in their next message, call tensor_do with only this confirm.",
    };
  }
  return perform(action, { admin, userId, self, chatId }, input);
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
