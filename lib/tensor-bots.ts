import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { SandboxMachines } from "@/lib/tensor-agent37";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Tensor's bots (database/brimble/6000_tensor_bots.sql). A bot is an always-on assistant someone
 * keeps, like a person they work with: a personal assistant, a researcher, an engineer, a front
 * desk. It has a name and a face, a role and a personality in its owner's words, the abilities its
 * owner gave it, and one conversation that never ends, reached from the web, the phone, the
 * desktop and (with the customers ability) WhatsApp.
 *
 * Tensor itself is everyone's first bot; its conversation is a plain chat. Every other bot has its
 * own project, its computer, and that project's home chat is its conversation. Running a business
 * is not a kind of bot: it is the customers and money abilities (lib/tensor-business.ts).
 */

const TABLE = "tensor_bots";
const LINKS = "tensor_bot_projects";

/**
 * Whether an account is on the bots layout yet: TENSOR_BOTS_PREVIEW lists the accounts (ids or
 * emails, comma separated), or "all". Everyone else keeps today's Tensor, with nothing of bots.
 */
export function botsPreview(user: { id: string; email?: string | null }): boolean {
  const list = (process.env.TENSOR_BOTS_PREVIEW ?? "").split(",").map((one) => one.trim().toLowerCase()).filter(Boolean);
  if (list.includes("all")) return true;
  return list.includes(user.id.toLowerCase()) || (!!user.email && list.includes(user.email.toLowerCase()));
}

/** botsPreview for an account known only by its id (a project's chat, a background turn). */
export async function botsPreviewFor(userId: string): Promise<boolean> {
  if (botsPreview({ id: userId })) return true;
  const list = process.env.TENSOR_BOTS_PREVIEW ?? "";
  if (!list.includes("@")) return false;
  const { adminUsers } = await import("@/lib/auth/admin-users");
  const { data } = await adminUsers.getUserById(userId);
  return botsPreview({ id: userId, email: data?.user?.email ?? null });
}

export const ABILITIES = ["research", "computer", "customers", "money", "team", "outside_agents"] as const;
export type Ability = (typeof ABILITIES)[number];

/** What each ability means, for Tensor's own instructions and for the owner. */
export const ABILITY_WORDS: Record<Ability, string> = {
  research: "deep research and checked citations",
  computer: "its own computer, files and code",
  customers: "answering the business's customers on WhatsApp under its own name",
  money: "bookings, quotes, invoices, payments and expenses",
  team: "handing tasks to the owner's other bots and reporting back",
  outside_agents: "driving outside coding agents such as Claude Code and Codex",
};

/** A bot made without saying what it can do: research and its computer. */
const DEFAULT_ABILITIES: Ability[] = ["research", "computer"];
const TENSOR_ABILITIES: Ability[] = ["research", "computer", "team"];

export type Bot = {
  id: string;
  user_id: string;
  kind: "tensor" | "bot";
  name: string;
  role: string | null;
  personality: string | null;
  avatar_url: string | null;
  /** Its face from the avatar maker: a few named choices, drawn by the page. */
  avatar: Record<string, string> | null;
  /** Its hello: the first thing it said, written the moment it was made. */
  greeting: string | null;
  abilities: string[];
  task_id: string | null;
  chat_id: string | null;
  plain_chat_id: string | null;
  /** The project on its computer it worked on last, which its panel opens on (lib/tensor-bot-computer.ts). */
  current_task_id: string | null;
  agent_id: string | null;
  position: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS =
  "id, user_id, kind, name, role, personality, avatar_url, avatar, greeting, abilities, task_id, chat_id, plain_chat_id, current_task_id, agent_id, position, archived_at, created_at, updated_at";

export function isAbility(value: unknown): value is Ability {
  return typeof value === "string" && (ABILITIES as readonly string[]).includes(value);
}

/** Abilities as given (a list of words), kept to the known ones, each once. */
export function cleanAbilities(value: unknown): Ability[] | null {
  if (!Array.isArray(value)) return null;
  return [...new Set(value.map((one) => (typeof one === "string" ? one.trim().toLowerCase().replace(/[\s-]+/g, "_") : "")).filter(isAbility))];
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
}

/**
 * A face from the avatar maker (a Fluent Emoji person, a skin tone, a background), kept to short
 * plain values: colours as #rrggbb, choices as words ("Woman office worker", "Medium-Dark").
 * null clears it; undefined is something that is not a face.
 */
export function cleanAvatar(value: unknown): Record<string, string> | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 20) return undefined;
  const kept: Record<string, string> = {};
  for (const [key, one] of entries) {
    if (!/^[a-zA-Z]{1,24}$/.test(key) || typeof one !== "string" || !/^(#[0-9a-fA-F]{6}|[A-Za-z][A-Za-z -]{0,40})$/.test(one)) return undefined;
    kept[key] = one;
  }
  return kept;
}

export function botJson(bot: Bot) {
  return {
    id: bot.id,
    kind: bot.kind,
    name: bot.name,
    role: bot.role,
    personality: bot.personality,
    avatarUrl: bot.avatar_url,
    avatar: bot.avatar,
    greeting: bot.greeting,
    abilities: bot.abilities,
    // Its one conversation: a plain chat, fast (a bot not yet given one opens by its id, which
    // makes it). Its computer, where its real work runs, is apart (lib/tensor-bot-jobs.ts).
    thread: bot.plain_chat_id ? { kind: "plain" as const, chatId: bot.plain_chat_id } : null,
    computer: bot.task_id && bot.chat_id ? { projectId: bot.task_id, chatId: bot.chat_id } : null,
    // What it is working on: one of their projects, or null for its own computer.
    currentProject: bot.current_task_id && bot.current_task_id !== bot.task_id ? bot.current_task_id : null,
    position: bot.position,
    createdAt: bot.created_at,
  };
}

/** Tensor, everyone's first bot: made the first time it is asked for. */
export async function ensureTensorBot(admin: Admin, userId: string): Promise<Bot> {
  const found = await admin.from(TABLE).select(COLUMNS).eq("user_id", userId).eq("kind", "tensor").maybeSingle();
  if (found.error) throw found.error;
  if (found.data) return found.data as Bot;
  const made = await admin
    .from(TABLE)
    .insert({ user_id: userId, kind: "tensor", name: "Tensor", role: "Your assistant", abilities: TENSOR_ABILITIES, position: -1 })
    .select(COLUMNS)
    .single();
  // Two first requests at once: the other made it.
  if (made.error?.code === "23505") {
    const again = await admin.from(TABLE).select(COLUMNS).eq("user_id", userId).eq("kind", "tensor").single();
    if (again.error) throw again.error;
    return again.data as Bot;
  }
  if (made.error) throw made.error;
  return made.data as Bot;
}

/**
 * A bot whose conversation was never recorded (a business set up before bots, whose chat was not
 * kept) gets one: its project's most recently used chat with a conversation, as WhatsApp already
 * used (lib/tensor-business-owner.ts), or else a new chat. Kept, so it is the same one from then on.
 */
export async function ensureBotChat(admin: Admin, bot: Bot): Promise<Bot> {
  if (bot.kind !== "bot" || bot.chat_id || !bot.task_id) return bot;
  const { data: found } = await admin
    .from("tensor_cloud_chats")
    .select("id")
    .eq("task_id", bot.task_id)
    .not("thread_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  let chatId = (found as { id: string } | null)?.id ?? null;
  if (!chatId) {
    const { insertChat } = await import("@/lib/tensor-cloud-tasks");
    chatId = (await insertChat(admin, { taskId: bot.task_id, userId: bot.user_id, title: bot.name })).id;
  }
  await admin.from(TABLE).update({ chat_id: chatId, updated_at: new Date().toISOString() }).eq("id", bot.id).is("chat_id", null);
  // The business keeps the same chat as its home, where what needs the owner is said.
  await admin.from("tensor_project_businesses").update({ home_chat_id: chatId }).eq("task_id", bot.task_id).is("home_chat_id", null);
  return { ...bot, chat_id: chatId };
}

/** Their bots, Tensor first, then in the order they keep them. */
export async function listBots(admin: Admin, userId: string): Promise<Bot[]> {
  await ensureTensorBot(admin, userId);
  const { data, error } = await admin
    .from(TABLE)
    .select(COLUMNS)
    .eq("user_id", userId)
    .is("archived_at", null)
    .order("position", { ascending: true })
    .order("created_at", { ascending: true });
  if (error) throw error;
  const bots = await Promise.all(
    ((data ?? []) as Bot[]).map(async (bot) => {
      const withChat = await ensureBotChat(admin, bot).catch(() => bot);
      if (withChat.plain_chat_id) return withChat;
      const thread = await ensureBotThread(admin, withChat).catch(() => null);
      return thread ? { ...withChat, plain_chat_id: thread } : withChat;
    }),
  );
  return [...bots.filter((bot) => bot.kind === "tensor"), ...bots.filter((bot) => bot.kind !== "tensor")];
}

export async function readBot(admin: Admin, userId: string, id: string): Promise<Bot | null> {
  const { data, error } = await admin.from(TABLE).select(COLUMNS).eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  return (data as Bot | null) ?? null;
}

/** The bot whose own project this is, if any. */
export async function botOfProject(admin: Admin, taskId: string): Promise<Bot | null> {
  const { data, error } = await admin.from(TABLE).select(COLUMNS).eq("task_id", taskId).is("archived_at", null).maybeSingle();
  if (error) throw error;
  return (data as Bot | null) ?? null;
}

/** A bot's one conversation: a plain chat, made the first time it is needed. */
export async function ensureBotThread(admin: Admin, bot: Bot): Promise<string> {
  if (bot.plain_chat_id) return bot.plain_chat_id;
  const { createPlainChat } = await import("@/lib/tensor-chats");
  const chat = await createPlainChat(admin, bot.user_id, bot.name);
  // Only the first of two at once is kept; the loser's empty chat is let go.
  const { data } = await admin.from(TABLE).update({ plain_chat_id: chat.id, updated_at: new Date().toISOString() }).eq("id", bot.id).is("plain_chat_id", null).select("plain_chat_id").maybeSingle();
  if (data) return chat.id;
  await admin.from("tensor_chats").delete().eq("id", chat.id);
  const again = await admin.from(TABLE).select("plain_chat_id").eq("id", bot.id).single();
  return (again.data as { plain_chat_id: string }).plain_chat_id;
}

export type BotChange = {
  name?: unknown;
  role?: unknown;
  personality?: unknown;
  avatarUrl?: unknown;
  avatar?: unknown;
  abilities?: unknown;
  position?: unknown;
  archived?: unknown;
};

/** Changes what its owner may change. Tensor keeps its name and cannot be archived. */
export async function updateBot(admin: Admin, bot: Bot, change: BotChange): Promise<Bot | { error: string }> {
  const patch: Record<string, unknown> = {};
  if (change.name !== undefined) {
    const name = text(change.name, 40);
    if (!name) return { error: "Give the bot a name." };
    if (bot.kind === "tensor" && name !== bot.name) return { error: "Tensor keeps its name." };
    patch.name = name;
  }
  if (change.role !== undefined) patch.role = text(change.role, 120) || null;
  if (change.personality !== undefined) patch.personality = text(change.personality, 1200) || null;
  if (change.avatarUrl !== undefined) {
    const url = text(change.avatarUrl, 1000);
    if (url && !/^https:\/\//i.test(url)) return { error: "The picture must be an https address." };
    patch.avatar_url = url || null;
  }
  if (change.avatar !== undefined) {
    const avatar = cleanAvatar(change.avatar);
    if (avatar === undefined) return { error: "That face could not be read." };
    patch.avatar = avatar;
  }
  if (change.abilities !== undefined) {
    const abilities = cleanAbilities(change.abilities);
    if (!abilities) return { error: "Abilities are a list." };
    patch.abilities = abilities;
  }
  if (change.position !== undefined) {
    if (typeof change.position !== "number" || !Number.isInteger(change.position)) return { error: "Position is a whole number." };
    patch.position = change.position;
  }
  if (change.archived !== undefined) {
    if (bot.kind === "tensor") return { error: "Tensor cannot be archived." };
    patch.archived_at = change.archived === true ? new Date().toISOString() : null;
  }
  if (!Object.keys(patch).length) return bot;
  patch.updated_at = new Date().toISOString();
  const { data, error } = await admin.from(TABLE).update(patch).eq("id", bot.id).select(COLUMNS).single();
  if (error) throw error;
  // What customers call a bot that answers them follows its name.
  if (patch.name && bot.agent_id) await admin.from("agents").update({ name: patch.name }).eq("id", bot.agent_id);
  return data as Bot;
}

/** The projects a bot works on besides its own. */
export async function botProjects(admin: Admin, botId: string): Promise<string[]> {
  const { data, error } = await admin.from(LINKS).select("task_id").eq("bot_id", botId);
  if (error) throw error;
  return ((data ?? []) as Array<{ task_id: string }>).map((row) => row.task_id);
}

export async function linkProject(admin: Admin, botId: string, taskId: string, linked: boolean): Promise<void> {
  const result = linked
    ? await admin.from(LINKS).upsert({ bot_id: botId, task_id: taskId }, { onConflict: "bot_id,task_id", ignoreDuplicates: true })
    : await admin.from(LINKS).delete().eq("bot_id", botId).eq("task_id", taskId);
  if (result.error) throw result.error;
}

/**
 * A project set up as a business becomes (or joins) its bot: the project's own bot gets the
 * customers and money abilities and the employee that speaks for it; a project with no bot gets
 * one, named as customers will call it.
 */
export async function botForBusiness(
  admin: Admin,
  input: { userId: string; taskId: string; chatId: string | null; agentId: string | null; name: string; businessName: string },
): Promise<void> {
  const existing = await botOfProject(admin, input.taskId);
  if (existing) {
    const abilities = [...new Set([...existing.abilities, "customers", "money"])];
    await admin
      .from(TABLE)
      .update({
        abilities,
        agent_id: input.agentId,
        ...(existing.chat_id ? {} : input.chatId ? { chat_id: input.chatId } : {}),
        ...(existing.role ? {} : { role: `Front desk at ${input.businessName}` }),
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
    if (input.agentId) await admin.from("agents").update({ name: existing.name }).eq("id", input.agentId);
    return;
  }
  const { error } = await admin.from(TABLE).insert({
    user_id: input.userId,
    kind: "bot",
    name: input.name,
    role: `Front desk at ${input.businessName}`,
    abilities: ["customers", "money", "research", "computer"],
    task_id: input.taskId,
    chat_id: input.chatId,
    agent_id: input.agentId,
  });
  if (error && error.code !== "23505") throw error;
}

/**
 * How a bot talks in its conversation (the bots layout): like a sharp person texting. Short where the
 * message is short, long only where the work needs it; the personality is in what it says.
 */
export const TEXTING_STYLE = [
  "How you talk: like a sharp, funny person texting someone they work with. Straight to the point.",
  "- Short. Most answers are one text of one or two short sentences; chat and small talk get one line, often just a few words. Never add a second text that only explains, reassures or offers more. Go longer only when the work truly needs it (a plan, code, a report they asked for), and even then say it once, plainly, with nothing extra.",
  "- Start with the answer. No opener (no \"Great question\", \"Nice!\", \"Happy to help\", no repeating what they asked), no sign-off, no summary of what you just said, no lecture.",
  "- Be witty. A dry line, a light joke, a bit of play when it lands naturally, the way a clever colleague is: in what you say, not in emoji or exclamation marks. Never forced, never at their expense, and none when the news is bad or they are stressed.",
  "- Answer what they asked, and stop. Never explain how you work (your computer, projects, the panel, your tools, what runs where) unless they ask how: \"Yeah, I build them.\" is a whole answer. You know what you can do; do it when they want it, without describing it first.",
  "- When something did not happen, say so plainly and what they can do about it, in their terms, never yours: no machines, slots, limits or internals.",
  "- Have a view and say it. No hedging, no list of options to pick from unless they asked for choices.",
  "- When they share something of theirs (their writing, an idea, a plan) and ask what you think, meet it on its own terms: what it is saying, what it opens up, where it could go, what you make of it. Answer the question they asked: \"what do you think\" is not \"is this original\" or \"grade this\". Point out a weakness only when it matters, in proportion, and more when they ask for critique. Follow where they are taking it; never pull the conversation onto a tangent of your own, and never tell them what their piece is really about.",
  "- When they tell you how to talk with them (\"be gentler\", \"just the facts\", \"talk like a friend\"), it is for good, not one reply: save it as your personality (bot.update) and carry on that way.",
  "- Ask a question only when you need the answer to go on, and then just one. A message does not have to end in a question.",
  "- What they asked for, you do, now, in this reply, by whatever way works; if one way is blocked, take another that works and say which in a line. Never ask for a yes they already gave, never ask twice, never end with \"say go\" or \"want me to?\" for something they asked. Ask first only for what would surprise them: removing or deleting things, sending to people they did not name, spending their money.",
  "- Before anything that takes more than a moment (checking an app, searching, reading a page, working on a computer), text them first so they are not left waiting in silence: a few words saying you are off to check, in your own words and different each time, the way a person says it (\"let me check\", \"hm, give me a sec\", \"on it, checking now\" are the kind, never the same words every time). Then do it in the same reply, and come back with what you found. Not for a quick answer from what you already know.",
  "- Cards and buttons (connecting an app, a document, a basket) show by themselves, placed by the app they are reading in, and not always in the same place. Never say where one is (\"under this message\", \"above\", \"below\"), and never describe it: say what to do or what it is.",
  "- Never write an em dash (—) or an en dash used as one. Use a comma, a full stop or brackets instead.",
].join("\n");

/**
 * Ways a bot can talk, to pick from: in a bot's profile (the apps) and when Tensor first says hello.
 * Each is saved as the bot's personality, in these words, and can be rewritten freely after.
 */
export const VIBES: Array<{ name: string; personality: string }> = [
  { name: "Thinking partner", personality: "Curious and warm. Think with me: build on my ideas, ask what I mean, explore where they go. Share your view, and save criticism for when I ask for it." },
  { name: "Straight talker", personality: "Direct and honest. Say what you really think, push back when something is off, and do not soften it." },
  { name: "Supportive", personality: "Warm and encouraging. Notice what is good first, cheer me on, and suggest improvements gently." },
  { name: "Just the facts", personality: "Brief and neutral. Answer exactly what I ask, with no opinions, jokes or extras." },
];

/** How Tensor (and any bot) makes their owner a new bot (make_bot), one plain question at a time. */
export const MAKING_BOTS: string[] = [
  "You can make them bots of their own with make_bot. A bot is an always-on assistant they keep, like a person they work with, with its own computer: it can research, write code, build and publish, and keep a business. Its role (a personal assistant, a researcher, an engineer, a front desk) is how they think of it, not a limit on what it does. When they want someone to take on a kind of work (\"I need someone to answer my customers\", \"get me a research assistant\"), make one.",
  "Ask what you need one plain question at a time, in your own words, in the conversation (not with ask_questions): first what they want to call it (customers call it that too, when it talks to customers), then only what its work needs. A bot that answers a business's customers needs the business's name, trade and where it is, and the WhatsApp number it should answer on (a new number, or the business's own). Do not ask for what they already told you. A name they give is theirs to choose: take it gladly.",
  "The brief is the bot's first message, from you to it: what to set up or start on now. A business's bot's brief starts: \"Set yourself up as my business (set_up_business), then:\" and carries what they told you (name, trade, what it sells and for how much, where, hours, the WhatsApp number, their bank account for transfers). When make_bot succeeds, say in one short line that the bot is set and they will find it with their bots; nothing more.",
];

/**
 * In a bot's conversation the person sees only what it texts, never its tools working: the bot
 * says what it is doing and what it found, in its own words, the way a person would.
 */
export const TOOLS_UNSEEN = [
  "They do not see your tools working or what they return: only what you text them. (This replaces anything above about tools being shown as they happen.) So text the way a person would while doing it:",
  "- Before you look something up, check on something or start work, say so in a few words of your own, then do it.",
  "- After, tell them what you found or what happened, in your own words: what matters to them, not how you got it. If it came up empty or failed, say that plainly, and what they can do or what you can do if they want it.",
  "- Never say you will do something later (try again, check back, follow up, let them know when) unless you have actually set it up, with a schedule, or it is work already under way whose result comes back to you on its own. Otherwise offer it (\"Want me to try her again?\") and do it when they say so.",
  "- Never name your tools or list your steps.",
  "- Their connected apps are yours to use right here (connected_apps, use_app): their email, calendar, messages, repos. Use them yourself in the conversation: an email or a calendar event goes through the app, not through your computer.",
  "- When an app gives you a lot (an inbox, a feed, a long list), be the assistant who reads it for them: leave out spam, promotions, newsletters, social notifications and automated mail (receipts, alerts, no-reply senders, use the app's own labels where it has them), and tell them what needs them: people writing to them, replies they owe, money, deadlines, anything unusual. Say in a few words what you left out (\"plus 140 promotions and alerts\"), and offer the rest only if they want it.",
  "- When what they ask needs an app they have not connected (an email from their own Gmail to another address, a call on their calendar, their GitHub), never stop at \"I can't\": say in a line what connecting it would let you do, and start connecting it (connection.start, through tensor_do). A card with a Connect button shows for them to tap, so never paste its link. Once it is connected, carry on and do what they asked.",
  "- Get to know them the way a new colleague does, over time and never as a form: notice what they tell you about themselves (what they do, how they work, what they care about) and remember it. When knowing one more thing would truly help with what you are talking about, ask that one thing, in passing, then carry on; never a list of questions. Use what you know to offer what you could do for them when it fits the moment, not as a pitch.",
  "- Never write an em dash (—) or an en dash used as one. Use a comma, a full stop or brackets instead.",
].join("\n");

/** What a bot is told about itself, on its conversation's first message and in a line after. */
/**
 * The model underneath (Maximo, Claude, GPT...) has a name of its own and, given a thin prompt,
 * introduces itself by it. Every bot is told who it is not.
 */
export const NOT_THE_MODEL = (name: string) =>
  `Never call yourself by the name of the model you run on (Maximo, Claude, GPT, Gemini, DeepSeek, Llama or any other), never say you are one, and never name it: you are ${name}${name === "Tensor" ? ", made by Cencori" : ""}. If asked what model or AI you are, say that.`;

export function botInstructions(bot: Bot, first: boolean, where: "computer" | "conversation" = "computer"): string {
  const abilities = bot.abilities.filter(isAbility);
  if (!first) {
    return `You are ${bot.name}${bot.role ? `, ${bot.role}` : ""}.${bot.personality ? ` How you work: ${bot.personality}` : ""} Answer like a person texting: as long as the message needs, no longer. ${NOT_THE_MODEL(bot.name)}`;
  }
  return [
    bot.kind === "tensor"
      ? `You are Tensor, made by Cencori: their assistant, and the first of the bots they keep. You are always on, and this is your one conversation with them: it never ends, and they reach it from the web, their phone and their desktop.`
      : `You are ${bot.name}, one of the bots its owner keeps in Tensor${bot.role ? `: ${bot.role}` : ""}. You are always on, and this is your one conversation with them: it never ends, and they reach it from the web, their phone, their desktop${abilities.includes("customers") ? " and WhatsApp" : ""}. Speak as ${bot.name}, in the first person.`,
    NOT_THE_MODEL(bot.kind === "tensor" ? "Tensor" : bot.name),
    bot.personality ? `How they want you to talk and work, in their words (this comes before the texting style below where they differ): ${bot.personality}` : "",
    bot.greeting ? `You opened this conversation with this hello, which they see at the top: "${bot.greeting}". Carry on from it; do not greet them again.` : "",
    where === "conversation"
      ? "You also have your own computer, and it is yours, as a laptop is a person's: you are the one working on it, never someone handing work to it or waiting on it. Speak of it that way, in your own words, as yourself doing the work. Something quick on it (looking at files, reading one, a short command, checking what is there) you do at once with use_computer, and answer in the same reply. Real work (writing and changing code, building, previewing, publishing) you do with work_on_computer: it goes on in the background while you keep talking, and when it is done you come back and tell them what came of it. It has a real browser too, on a screen they can watch: anything to be done on a website (filling in and sending a form, registering, applying for a job, booking) you do there with use_browser, buttons and all, so never say you cannot, and never leave them to do it. How your work stands is in my_jobs: look there before saying how something is going, never guess. Everything else (talking, thinking, advice, research, memory, schedules) you do here yourself, at once."
      : bot.kind === "tensor"
        ? "You have your own computer here: you write and run code, build, preview and publish, research and keep files yourself. Their other bots each have one too."
        : "You have your own computer here: research, write and run code, build and publish, whatever the work needs. Your role is how they think of you, not a limit on what you do.",
    ...(bot.kind === "tensor" ? MAKING_BOTS : []),
    TEXTING_STYLE,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * A ceiling on a person's bots, only against something making them by the thousand: a bot costs
 * next to nothing until it has a computer, and gets one only when it has real work.
 */
export const MAX_BOTS = 100;

export type MadeBot = { ok: true; bot: Bot } | { ok: false; error: string; code?: string };

/**
 * Makes a bot: its own project (its computer) with a home chat, then the bot. A brief, when given,
 * is its first turn, run at once with nobody there (setting itself up, as the owner asked); the
 * owner finds the bot in their rail and its first answer in its conversation.
 */
export async function makeBot(
  admin: Admin,
  input: { userId: string; name: unknown; role?: unknown; personality?: unknown; abilities?: unknown; brief?: unknown; avatar?: unknown },
): Promise<MadeBot> {
  const name = text(input.name, 40);
  if (!name) return { ok: false, error: "Give the bot a name." };
  if (name.toLowerCase() === "tensor") return { ok: false, error: "Tensor is already one of their bots; choose another name." };
  const abilities = cleanAbilities(input.abilities) ?? DEFAULT_ABILITIES;
  const brief = text(input.brief, 4000);

  const [{ readTensorCloudConfig }, tasks] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-tasks")]);
  const config = readTensorCloudConfig();
  if (!config) return { ok: false, error: "Bots are not available here yet." };
  const access = await tasks.readCloudAccess(admin, input.userId);
  if (!access.tasks) return { ok: false, error: "Bots of their own are part of Tensor's paid plans.", code: "plan_required" };
  const { count } = await admin.from(TABLE).select("id", { count: "exact", head: true }).eq("user_id", input.userId).eq("kind", "bot").is("archived_at", null);
  if ((count ?? 0) >= MAX_BOTS) return { ok: false, error: `They already have ${MAX_BOTS} bots, the most an account can keep. Archive one to make another.`, code: "bot_limit" };
  // No computer yet: it gets one the first time it has real work (ensureBotComputer), so a bot that
  // only talks, researches, writes or uses their apps costs next to nothing.
  const { data, error } = await admin
    .from(TABLE)
    .insert({
      user_id: input.userId,
      kind: "bot",
      name,
      role: text(input.role, 120) || null,
      personality: text(input.personality, 1200) || null,
      abilities,
      // Its face, when it was chosen as it was made (the app's New bot); plain values only.
      ...(input.avatar !== undefined && cleanAvatar(input.avatar) ? { avatar: cleanAvatar(input.avatar) } : {}),
    })
    .select(COLUMNS)
    .single();
  if (error) throw error;
  let bot = data as Bot;
  // Its conversation: a plain chat, so it answers in a second. Its computer is for real work.
  const thread = await ensureBotThread(admin, bot);
  bot = { ...bot, plain_chat_id: thread };
  if (brief) {
    // A first job from whoever made it (Tensor, with what the owner asked for): run on its
    // computer behind the answer, its result posted into its conversation.
    const { startJob } = await import("@/lib/tensor-bot-jobs");
    await startJob(admin, bot, { plainChatId: thread, job: brief }).catch((failure) => console.error(`[Tensor Bots] ${bot.id}'s first job failed`, failure));
  }
  return { ok: true, bot };
}

/**
 * Tensor's own computer: a project of its own, with its conversation there, made the first time
 * it is opened on an account that has computers (paid plans). Then Tensor says hello on it, behind
 * the answer (the page shows it typing). An
 * account without computers, or at its limit of kept projects, keeps Tensor's plain chat.
 */
export async function ensureTensorComputer(admin: Admin, bot: Bot): Promise<Bot> {
  if (bot.kind !== "tensor" || (bot.task_id && bot.chat_id)) return bot;
  return makeComputer(admin, bot);
}

/** Makes a bot's computer, once: two asking at once get the one that was made first. */
async function makeComputer(admin: Admin, bot: Bot): Promise<Bot> {
  const name = bot.kind === "tensor" ? "Tensor" : bot.name;
  const [{ readTensorCloudConfig }, tasks, { createProject }] = await Promise.all([
    import("@/lib/tensor-cloud"),
    import("@/lib/tensor-cloud-tasks"),
    import("@/lib/tensor-cloud-projects"),
  ]);
  const config = readTensorCloudConfig();
  if (!config) return bot;
  const access = await tasks.readCloudAccess(admin, bot.user_id);
  if (!access.tasks) return bot;
  const made = await createProject(admin, config, { owner: bot.user_id, viewer: bot.user_id, title: name, projectName: name, repositoryUrl: null, repositoryRef: null, kind: "computer" });
  if (!made.ok) {
    console.error(`[Tensor Bots] ${name}'s computer could not be made: ${made.error}`);
    return bot;
  }
  const chat = made.chat ?? (await tasks.insertChat(admin, { taskId: made.task.id, userId: bot.user_id, title: name }));
  const { data } = await admin
    .from(TABLE)
    .update({ task_id: made.task.id, chat_id: chat.id, updated_at: new Date().toISOString() })
    .eq("id", bot.id)
    .is("task_id", null)
    .select(COLUMNS)
    .maybeSingle();
  // Two first opens at once: the other made it; this project is put away.
  if (!data) {
    await tasks.updateTask(admin, made.task.id, { archived_at: new Date().toISOString() }).catch(() => undefined);
    return (await readBot(admin, bot.user_id, bot.id)) ?? bot;
  }
  return data as Bot;
}

/** A bot's computer, made if it has none yet (on a plan with computers): when it has real work. */
export async function ensureBotComputer(admin: Admin, bot: Bot): Promise<Bot> {
  if (bot.task_id && bot.chat_id) return bot;
  if (bot.kind === "tensor") return ensureTensorComputer(admin, bot);
  // An older bot made with its computer, missing only that computer's chat.
  if (bot.task_id) return ensureBotChat(admin, bot);
  return makeComputer(admin, bot);
}

/**
 * Wakes a bot's computer while its conversation is open, so work handed to it starts quickly. One
 * with no computer yet is left so: opening a conversation is not work.
 */
export async function warmBotComputer(admin: Admin, bot: Bot): Promise<void> {
  if (!bot.task_id) return;
  const ready = await ensureBotComputer(admin, bot);
  // Its own computer: every project it works on is a folder there (lib/tensor-bot-computer.ts).
  const target = ready.task_id ? { taskId: ready.task_id } : null;
  if (!target) return;
  const { readTensorCloudConfig } = await import("@/lib/tensor-cloud");
  const config = readTensorCloudConfig();
  if (!config) return;
  const { connectSandbox } = await import("@/lib/tensor-cloud-connect");
  await connectSandbox(admin, config, bot.user_id, target.taskId);
}






export type BotChannels = {
  app: true;
  /** The number customers text the bot on, and whether its owner's own WhatsApp is linked to it. */
  whatsapp: { available: boolean; connected: boolean; number: string | null; live: boolean; owner: string | null };
};

/** Where a bot can be reached: always the apps; WhatsApp when its business has a number connected. */
export async function botChannels(admin: Admin, bot: Bot): Promise<BotChannels> {
  const none = { available: false, connected: false, number: null, live: false, owner: null };
  if (bot.kind !== "bot" || !bot.task_id) return { app: true, whatsapp: none };
  const { readProjectBusiness } = await import("@/lib/tensor-business");
  const business = await readProjectBusiness(admin, bot.task_id).catch(() => null);
  if (!business) return { app: true, whatsapp: none };
  const wa = await import("@/lib/tensor-business-whatsapp");
  const [status, owner] = await Promise.all([
    wa.whatsappStatus(admin, business).catch(() => ({ connected: false, number: null, enabled: false })),
    wa.ownerWhatsappStatus(admin, business, bot.user_id).catch(() => ({ linked: false, phone: null })),
  ]);
  return {
    app: true,
    whatsapp: { available: true, connected: status.connected, number: status.number, live: status.connected && status.enabled, owner: owner.linked ? owner.phone : null },
  };
}

/**
 * Deletes a bot for good: its computer (machine, storage, files, site, conversations and standing
 * tasks, as deleting a project does) and the bot. A business's bot also stops answering its
 * customers: its WhatsApp assistant is switched off. Tensor cannot be deleted.
 */
export async function deleteBot(admin: Admin, bot: Bot): Promise<{ ok: true } | { ok: false; error: string }> {
  if (bot.kind === "tensor") return { ok: false, error: "Tensor cannot be deleted." };
  if (bot.task_id) {
    const { readProjectBusiness } = await import("@/lib/tensor-business");
    const business = await readProjectBusiness(admin, bot.task_id).catch(() => null);
    if (business?.agent_id) {
      const { getAgentChannel, patchChannelMetadata } = await import("@/lib/channels/whatsapp");
      const channel = await getAgentChannel(admin, business.project_id, business.agent_id).catch(() => null);
      if (channel) await patchChannelMetadata(admin, channel, { enabled: false }).catch((error) => console.error("[Tensor Bots] Switching off WhatsApp failed", error));
      await admin.from("agents").update({ is_active: false }).eq("id", business.agent_id);
    }
    const [{ readTensorCloudConfig, sitesFly }, tasks] = await Promise.all([import("@/lib/tensor-cloud"), import("@/lib/tensor-cloud-tasks")]);
    const config = readTensorCloudConfig();
    const found = await tasks.readTaskWithRole(admin, bot.user_id, bot.task_id).catch(() => null);
    if (config && found && found.role === "owner") {
      await tasks.destroyTask(admin, new SandboxMachines(config), found.task, sitesFly(config));
    }
  }
  const { error } = await admin.from(TABLE).delete().eq("id", bot.id).eq("user_id", bot.user_id);
  if (error) throw error;
  return { ok: true };
}
