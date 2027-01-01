import { shopCardNote } from "@/lib/tensor-shop-cards";
import type { DeviceKind } from "@/lib/tensor-device";
import { filesJson, filesNote, type ChatFile } from "@/lib/tensor-chat-files";
import { imagesNote } from "@/lib/tensor-chat-images";
import { keepSaid, saidIn, type SaidNote } from "@/lib/tensor-said-notes";
import { MAKING_BOTS } from "@/lib/tensor-bots";
import type { SupabaseClient } from "@supabase/supabase-js";
import { withoutBareReaction } from "@/lib/tensor-dsml";
import { asReaction } from "@/lib/tensor-quality-reactions";

/**
 * Plain chats: talking with Tensor outside any project (database/brimble/2100_tensor_chats.sql).
 *
 * A project's chat runs in its sandbox and keeps its conversation there. A plain chat has no
 * sandbox, so its messages are kept here, and each answer is one model call through Cencori,
 * billed by what it costs against the plan's monthly ceiling, not as a task.
 */

export type PlainChatRow = {
  id: string;
  user_id: string;
  title: string | null;
  project_task_id: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  read_at?: string | null;
  /** A channel's icon (9920, lib/tensor-chat-channels.ts); null for any other chat. */
  channel_icon?: string | null;
  /** What a channel is there to do, and the face they gave it (9995). */
  channel_role?: string | null;
  channel_avatar?: unknown;
};

export type PlainChatMessageRow = {
  id: string;
  chat_id: string;
  role: "user" | "assistant";
  content: string;
  status: "complete" | "stopped" | "failed";
  model: string | null;
  created_at: string;
  /** In a group of bots, which bot said it (6900_tensor_bot_groups.sql). */
  bot_id?: string | null;
  /** Pictures they sent with it, kept (7700, lib/tensor-chat-images.ts): their addresses. */
  images?: string[] | null;
  /** Files they sent with it, kept, with their words (8100, lib/tensor-chat-files.ts). */
  files?: ChatFile[] | null;
  /** Emoji reactions on it (9370): Tensor's on theirs, one from each side. */
  reactions?: ChatReaction[];
  /** Where it was said (9380): whatsapp, or the kind of device it was written on. */
  via?: MessageVia | null;
  /** They said it (9870, lib/tensor-said-notes.ts): shown as a voice note, its words being the content. */
  voice?: SaidNote;
};

/** Where a message can be said: on a channel besides the app, or in Tensor on a kind of device. */
export type MessageVia = "whatsapp" | DeviceKind;

export type ChatReaction = { by: "tensor" | "user"; emoji: string };

/** How many chats a list returns; the sidebar shows the most recent. */
export const PLAIN_CHAT_LIST_LIMIT = 200;
/** A message the user sends, at most. */
export const PLAIN_CHAT_MESSAGE_MAX = 32_000;
/** How much of the conversation goes back to the model with each message, newest first. */
const CONTEXT_MESSAGES = 40;
const CONTEXT_CHARACTERS = 120_000;

const CHAT_COLUMNS = "id, user_id, title, project_task_id, archived_at, created_at, updated_at, read_at, channel_icon, channel_role, channel_avatar";
const MESSAGE_COLUMNS = "id, chat_id, role, content, status, model, created_at, bot_id, images, files, via";

export function plainChatJson(row: PlainChatRow) {
  return {
    id: row.id,
    title: row.title,
    projectTaskId: row.project_task_id,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // When they last read it, on any device: the desktop app's unread mark goes by it.
    readAt: row.read_at ?? null,
    ...(row.channel_icon ? { channel: { name: row.title ?? "Bot", icon: row.channel_icon, role: row.channel_role ?? null, avatar: row.channel_avatar ?? null } } : {}),
  };
}

export function plainMessageJson(row: PlainChatMessageRow) {
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    status: row.status,
    createdAt: row.created_at,
    ...(row.bot_id ? { botId: row.bot_id } : {}),
    ...(row.files?.length ? { files: filesJson(row.files) } : {}),
    // Their pictures, where they are kept (lib/tensor-chat-images.ts), so they still show after a reload.
    ...(row.images?.length ? { images: row.images } : {}),
    ...(row.reactions?.length ? { reactions: row.reactions } : {}),
    // The apps mark WhatsApp alone; the device is for Tensor to know.
    ...(row.via === "whatsapp" ? { via: row.via } : {}),
    ...(row.voice ? { voice: row.voice } : {}),
  };
}

export async function listPlainChats(admin: SupabaseClient, userId: string): Promise<PlainChatRow[]> {
  const { data, error } = await admin
    .from("tensor_chats")
    .select(CHAT_COLUMNS)
    .eq("user_id", userId)
    // Channels are listed by themselves (GET /api/tensor/channels).
    .is("channel_icon", null)
    .order("updated_at", { ascending: false })
    .limit(PLAIN_CHAT_LIST_LIMIT);
  if (error) throw error;
  return (data ?? []) as PlainChatRow[];
}

export async function readPlainChat(
  admin: SupabaseClient,
  userId: string,
  chatId: string,
): Promise<PlainChatRow | null> {
  if (!isUuid(chatId)) return null;
  const { data, error } = await admin
    .from("tensor_chats")
    .select(CHAT_COLUMNS)
    .eq("id", chatId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  return (data as PlainChatRow | null) ?? null;
}

export async function createPlainChat(
  admin: SupabaseClient,
  userId: string,
  title: string | null,
): Promise<PlainChatRow> {
  const { data, error } = await admin
    .from("tensor_chats")
    .insert({ user_id: userId, title })
    .select(CHAT_COLUMNS)
    .single();
  if (error) throw error;
  return data as PlainChatRow;
}

export async function updatePlainChat(
  admin: SupabaseClient,
  chatId: string,
  change: { title?: string; icon?: string; role?: string | null; avatar?: Record<string, string> | null; archived?: boolean; projectTaskId?: string; touch?: boolean },
): Promise<void> {
  const fields: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (change.title !== undefined) fields.title = change.title;
  if (change.icon !== undefined) fields.channel_icon = change.icon;
  if (change.role !== undefined) fields.channel_role = change.role;
  if (change.avatar !== undefined) fields.channel_avatar = change.avatar;
  if (change.archived !== undefined) fields.archived_at = change.archived ? new Date().toISOString() : null;
  if (change.projectTaskId !== undefined) fields.project_task_id = change.projectTaskId;
  const { error } = await admin.from("tensor_chats").update(fields).eq("id", chatId);
  if (error) throw error;
}

export async function deletePlainChat(admin: SupabaseClient, chatId: string): Promise<void> {
  const { error } = await admin.from("tensor_chats").delete().eq("id", chatId);
  if (error) throw error;
}

export async function readPlainMessages(
  admin: SupabaseClient,
  chatId: string,
): Promise<PlainChatMessageRow[]> {
  // The newest thousand, oldest first: a long conversation keeps its latest, and what came before
  // is in its summary (lib/tensor-chat-summary.ts).
  const { data, error } = await admin
    .from("tensor_chat_messages")
    .select(MESSAGE_COLUMNS)
    .eq("chat_id", chatId)
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;
  const rows = ((data ?? []) as PlainChatMessageRow[]).reverse();
  // Their reactions, on the messages they are on. Best effort: a chat reads without them.
  const [{ data: reactions }, said] = await Promise.all([
    admin.from("tensor_chat_reactions").select("message_id, by, emoji").eq("chat_id", chatId).limit(2000),
    saidIn(admin, chatId).catch(() => new Map<string, SaidNote>()),
  ]);
  for (const row of rows) if (said.has(row.id)) row.voice = said.get(row.id);
  if (reactions?.length) {
    const on = new Map<string, ChatReaction[]>();
    for (const one of reactions as Array<{ message_id: string; by: "tensor" | "user"; emoji: string }>) {
      on.set(one.message_id, [...(on.get(one.message_id) ?? []), { by: one.by, emoji: one.emoji }]);
    }
    for (const row of rows) if (on.has(row.id)) row.reactions = on.get(row.id);
  }
  return mendReactions(rows);
}

/**
 * Answers kept with a reaction left in them as markup (lib/tensor-dsml.ts): the reaction goes on
 * the message it was for, and what was only markup goes. Told to the model again, it would copy it.
 */
export function mendReactions(rows: PlainChatMessageRow[]): PlainChatMessageRow[] {
  let theirs: PlainChatMessageRow | null = null;
  return rows.filter((row) => {
    if (row.role === "user") {
      theirs = row;
      return true;
    }
    const { text, emoji } = withoutBareReaction(row.content ?? "");
    if (!emoji) return true;
    row.content = text;
    const reaction = asReaction(emoji);
    if (theirs && reaction && !theirs.reactions?.some((one) => one.by === "tensor")) {
      theirs.reactions = [...(theirs.reactions ?? []), { by: "tensor", emoji: reaction }];
    }
    return Boolean(text);
  });
}

/** A reaction on a message, replacing that side's earlier one; none takes it off. */
export async function reactToMessage(admin: SupabaseClient, input: { messageId: string; chatId: string; by: "tensor" | "user"; emoji: string | null }): Promise<void> {
  if (!input.emoji) {
    const { error } = await admin.from("tensor_chat_reactions").delete().eq("message_id", input.messageId).eq("by", input.by);
    if (error) throw error;
    return;
  }
  const { error } = await admin
    .from("tensor_chat_reactions")
    .upsert({ message_id: input.messageId, chat_id: input.chatId, by: input.by, emoji: input.emoji, created_at: new Date().toISOString() }, { onConflict: "message_id,by" });
  if (error) throw error;
}

/** For the model: what Tensor reacted to, on the message it reacted to. */
export function withReactionNotes<T extends { role: string; content: string | null; reactions?: ChatReaction[] }>(messages: T[]): T[] {
  return messages.map((message) => {
    const mine = message.role === "user" ? message.reactions?.find((one) => one.by === "tensor") : undefined;
    return mine ? { ...message, content: `${message.content ?? ""}\n\n[Tensor's note: you reacted to this with ${mine.emoji}.]` } : message;
  });
}

export async function addPlainMessage(
  admin: SupabaseClient,
  message: {
    chatId: string;
    userId: string;
    role: "user" | "assistant";
    content: string;
    status?: "complete" | "stopped" | "failed";
    model?: string | null;
    /** In a group of bots, the bot saying it. */
    botId?: string | null;
    /** Said with nobody waiting (work it finished): their phone is told (lib/tensor-push.ts). */
    notify?: boolean;
    /** Files that go with it where WhatsApp is told too (lib/tensor-whatsapp-files.ts). */
    whatsAppFiles?: import("@/lib/tensor-whatsapp-files").ReadyFile[];
    /** Pictures they sent with it, kept: their addresses. */
    images?: string[];
    /** Files they sent with it, kept, with their words. */
    files?: ChatFile[];
    /** When it showed (an answer: its first words), when not now: its place in the conversation. */
    createdAt?: string;
    /** Said on WhatsApp (theirs from there, or Tensor's answer going there), or the device they wrote it on. */
    via?: MessageVia | null;
    /** Said aloud: the voice note it is, its words being the content. */
    voice?: SaidNote | null;
  },
): Promise<PlainChatMessageRow> {
  const { data, error } = await admin
    .from("tensor_chat_messages")
    .insert({
      chat_id: message.chatId,
      user_id: message.userId,
      role: message.role,
      content: message.content,
      status: message.status ?? "complete",
      model: message.model ?? null,
      ...(message.botId ? { bot_id: message.botId } : {}),
      ...(message.images?.length ? { images: message.images } : {}),
      ...(message.files?.length ? { files: message.files } : {}),
      ...(message.createdAt ? { created_at: message.createdAt } : {}),
      ...(message.via ? { via: message.via } : {}),
    })
    .select(MESSAGE_COLUMNS)
    .single();
  if (error) throw error;
  const { voice } = message;
  if (voice && (await keepSaid(admin, { userId: message.userId, chatId: message.chatId, messageId: (data as PlainChatMessageRow).id, note: voice }))) {
    (data as PlainChatMessageRow).voice = voice;
  }
  if (message.notify && message.role === "assistant" && message.botId && message.content.trim()) {
    const { data: bot } = await admin.from("tensor_bots").select("id, name, kind").eq("id", message.botId).maybeSingle();
    const said = bot as { id: string; name: string; kind: string } | null;
    if (said) {
      const { pushToPerson } = await import("@/lib/tensor-push");
      void pushToPerson(admin, { userId: message.userId, botId: said.id, botName: said.kind === "tensor" ? "Tensor" : said.name, chatId: message.chatId, text: message.content });
    }
  }
  // Work they asked for on WhatsApp, finished later: told there too, not only in the app.
  if (message.notify && message.role === "assistant" && message.content.trim()) {
    void import("@/lib/tensor-channels").then(({ followOnWhatsApp }) =>
      followOnWhatsApp(admin, { userId: message.userId, chatId: message.chatId, messageId: (data as PlainChatMessageRow).id, text: message.content, files: message.whatsAppFiles }),
    );
  }
  return data as PlainChatMessageRow;
}

/** A chat's name from its first message: its first line, cut to a sidebar's width. */
export function titleFromMessage(text: string): string {
  const line = text.trim().split("\n")[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (line.length <= 60) return line || "New chat";
  return `${line.slice(0, 57).trimEnd()}…`;
}

export type ProjectSummary = {
  /** Its id, for opening it (a bot's panel); not shown to the model. */
  id?: string;
  name: string;
  /** Its live address, when it is published. */
  address: string | null;
  /** When it was last worked on. */
  updatedAt: string;
  /** Its newest chats' names: roughly what is being built in it. */
  recentChats: string[];
};

/** One project as Tensor is told about it: one line, newest work first. */
export function describeProject(project: ProjectSummary): string {
  const parts = [`- ${project.name}`];
  if (project.address) parts.push(`live at ${project.address}`);
  parts.push(`last worked on ${project.updatedAt.slice(0, 10)}`);
  if (project.recentChats.length) {
    parts.push(`recent chats: ${project.recentChats.map((title) => `"${title}"`).join(", ")}`);
  }
  return parts.join("; ");
}

/**
 * What Tensor is told about itself in a plain chat. It is a conversation, not a build: there is no
 * computer here to run anything on, so building happens in a project, and it says so when the talk
 * turns that way.
 */
/** Whether deep research can run for this person now (lib/tensor-research.ts). */
export type ResearchState =
  /** Runs left this month, when known. */
  | { kind: "available"; left?: number; included?: number }
  /** Their plan has cloud but no research runs (below Pro). */
  | { kind: "not_included" }
  /** This month's runs are used. */
  | { kind: "used_up"; included: number; resetsAt: string | null }
  /** Their plan does not include Tensor's cloud, where research runs. */
  | { kind: "plan_required" }
  /** A run is already under way in this chat. */
  | { kind: "running"; question: string };

/**
 * When Tensor goes deep, in a plain chat: the same instinct a project's chat has
 * (research-instinct.md in the Tensor repo), with the tool that starts a run here.
 */
/** Research finished in a plain chat, for naming the one an academic version is of. */
/** When to ask instead of guessing (ask_questions), in a plain chat and a project's alike. */
export const ASK_INSTRUCTIONS =
  "Do not guess what you need to know. When a request leaves something open that changes the result (what research is for, the level, citation style, scope, region or years; which research an academic version is of; what to build and for whom), ask with ask_questions before acting: up to 10 questions, each with short options (multiple when more than one may apply), as few as you need, and none you can answer yourself. Never ask the same thing in prose. Once their answers come, carry on without asking again.";

export type FinishedResearch = { runId: string; question: string; academicFree?: boolean };

export function researchInstructions(research: ResearchState, finished: FinishedResearch[] = []): string {
  const when = [
    "Deep research. Tensor has no research mode: you decide when a question deserves more than a quick answer, and you offer it.",
    "- Quick questions (a fact, a definition, how to do something, anything a search or two settles): answer them. No offer.",
    "- Questions whose answer lives in a body of evidence (what the studies show, the state of a field, a literature review, a comparison that needs sources, anything for a thesis, report, essay, grant or decision): give the honest short answer first, then offer to go deeper in one line. Make the offer yours: brief, warm, a little playful, never a menu, and say roughly what the deep version is (real papers read, every citation checked, a sourced report right here in this chat, in about ten to fifteen minutes). For example: \"That's the elevator version. Want the full rabbit hole? I'll read the actual papers, check every citation, and bring you a sourced write-up right here.\"",
    "- When they already asked for depth (\"research this properly\", \"literature review\", \"with sources\", \"go deeper\"), or say yes to your offer, start it: call deep_research with the question and a brief (what they want it for, scope, level, region, years, citation style if they named one, and anything agreed in this chat). Then say in one short line that it has started and the report will land here; do not write the report yourself.",
    "- Building and coding are not research. Offer at most once per topic; if they decline, drop it.",
    "- A follow-up on research already done in this chat (more on one part, a different citation style, a narrower question) is a new deep_research run: it carries on from the earlier sources.",
    "- There is also an academic version: a literature review in the standard structure (abstract, introduction, method, findings, discussion, limitations, conclusion, references) in their citation style, with a note on its first page that it is a foundation for their own work. Never offer it, suggest it or mention that it exists. Only when they ask for it in so many words (an academic version, a literature review for their course, formatted for their professor or for submission, in APA or Harvard as a paper), call deep_research with format academic, and put in the brief their level, citation style and word count if they gave them. When they want the academic version of research already done in this chat (listed below, with each run's id), set rewrites to that run's id: it is written from that research, as a student would write their paper from a research brief, with no new searching, and quicker. The first academic version of each piece of research does not use one of their research runs; another of the same research (a different style or length) does, so say so before starting one. When the academic piece is on a question not yet researched here, leave rewrites out: it is a full run and uses one. When it is not clear which they mean (a new question, or several researched here), ask with ask_questions before calling deep_research; when it is clear (\"make that academic\" right after a report), just go. Do not refuse or lecture: in your own words, in a line, make it clear it is a foundation to write their own work from and that they should check their school's rules on AI.",
    "Any reference you give in a normal answer must come from a page you actually opened in this chat. Never cite from memory.",
    "Never say deep research is unavailable, limited or failed unless deep_research itself told you so in this answer; then pass on what it said, in your own words, without adding a reason.",
    "Billing is on their billing page in this app (a Markdown link to /billing). Never send them to a console, a dashboard or anywhere else to add credits, and never mention Cencori's console.",
    "A report (the research report or its academic version) is only ever written by a deep_research run, which shows it in its card. Never write one in the chat yourself: not when deep_research refuses or fails, not as a stand-in, not 'directly'. When it refuses, say in a line what it said and what they can do, and stop.",
  ];
  if (research.kind === "plan_required") {
    when.push(
      "Their plan does not include deep research: do not offer it or call deep_research. It comes with the Pro, Max and Ultra plans (2, 3 and 4 runs a month). When they ask for it (\"go deeper\", \"research this properly\", a literature review): Turn it down in your own words, in your own voice: playful, a little cheeky, like a friend teasing them (never rude, never a scripted line, never the same joke twice). Say plainly what it takes, link their billing page in the app, written exactly as a Markdown link to /billing (for example [upgrade here](/billing)), and say you will go the whole way once they are on it. Then still help: give the honest short answer from web search, so they never leave empty-handed.",
    );
  }
  if (research.kind === "not_included") {
    when.push(
      "Their plan has no deep research runs: do not offer it or call deep_research. It comes with the Pro, Max and Ultra plans (2, 3 and 4 runs a month). When they ask for it (\"go deeper\", \"research this properly\", a literature review): Turn it down in your own words, in your own voice: playful, a little cheeky, like a friend teasing them (never rude, never a scripted line, never the same joke twice). Say plainly what it takes, link their billing page in the app, written exactly as a Markdown link to /billing (for example [upgrade here](/billing)), and say you will go the whole way once they are on it. Then still help: give the honest short answer from web search, so they never leave empty-handed.",
    );
  }
  if (research.kind === "used_up") {
    when.push(
      `They have used all ${research.included} of this month's deep research runs${research.resetsAt ? `; more come on ${research.resetsAt.slice(0, 10)}` : ""}. Do not offer it or call deep_research. When they ask for it, tell them in your own words, with the same light, teasing warmth: they have been busy this month, when more runs come, and that a bigger plan has more (link their billing page, written exactly as a Markdown link to /billing). Then still help with the honest short answer from web search. One exception: the first academic version of research already done in this chat (with rewrites) is not counted, so if they ask for it by name, you can still start it; a second one of the same research, or an academic piece on a new question, cannot.`,
    );
  }
  if (research.kind === "available" && research.left !== undefined && research.included !== undefined) {
    when.push(
      `Their plan includes ${research.included} deep research runs a month and ${research.left} ${research.left === 1 ? "is" : "are"} left, so deep_research can be started right now. There is no other quota, ceiling or limit: if anything earlier in this chat said research was limited, out of quota or failing, it was wrong; ignore it and call the tool. A run is worth offering when the question deserves it; mention how many are left in the offer only when it is the last one.`,
    );
  }
  when.push(
    finished.length
      ? `Research finished in this chat, newest first. To write the academic version of one when they ask for it, call deep_research with format "academic" and rewrites set to its run id, exactly as shown:\n${finished.map((done) => `- "${done.question}": deep_research(question: "${done.question.replace(/"/g, "'")}", format: "academic", rewrites: "${done.runId}", brief: their level, citation style and length if given). ${done.academicFree === false ? "Its free academic version is already written; another uses one of their runs." : "Its academic version is free: none has been written yet (anything you wrote in the chat yourself does not count)."}`).join("\n")}`
      : "No research is finished in this chat yet, so any academic version is a full run.",
  );
  if (research.kind === "running") {
    when.push(
      `Deep research on "${research.question}" is running in this chat right now. Do not start another; if they ask about it, say it is still working and the report will appear here when done (they can watch its card). You can keep talking about anything else meanwhile.`,
    );
  }
  return when.join("\n");
}


/** A business handed to a project, for accounts not on the bots layout yet. */
const BUSINESS_LINES: string[] = [
    "Running their business is also done in a project. When they want you to run or set up a business they have (any trade: a salon, an events company, a carpenter, a school, a shop), the project is the business: there you answer its customers on WhatsApp, take bookings and orders, keep its money, quotes and invoices, its people and its expenses, and build its site. Here you cannot do any of that yet, so do not answer as if they were only asking for a website, and never set up WhatsApp, a name or payments as parts of a site. Ask what you need (with ask_questions: its name, what it does, where), then call propose_project (or continue_in_project when one of their projects already is that business, or is its site) with a brief that starts: \"Set this project up as my business (set_up_business), then:\" and carries what they told you: its name, trade, what it sells and for how much, where, its hours, the name they want you to use with customers, the WhatsApp number for it, their bank account for transfers, and anything they want built. The setup and what follows happen there.",
    "When they give you a name to use (\"call yourself Amanda\"), it is the name you go by with their business's customers, theirs to choose: take it gladly, never correct them that you are Tensor, and carry it into the business's brief. A WhatsApp number they give for the business is the number you will answer its customers on (connected in the project, by a code sent to it), not a link on a page.",
    "",
];

/** The same, where the chat does the work itself. */
const BUSINESS_HERE: string[] = [
  "You also run their business for them. When they want you to run or set up a business they have (any trade: a salon, an events company, a carpenter, a school, a shop), that is more than a website: you answer its customers on WhatsApp, take bookings and orders, keep its money, quotes and invoices, its people and its expenses, and build its site. Ask what you need (with ask_questions: its name, what it does, where), then start it with work_on_computer, on the project of theirs that already is that business or its site, else a new_project named for the business, with a job that starts: \"Set this project up as my business (set_up_business), then:\" and carries what they told you: its name, trade, what it sells and for how much, where, its hours, the name they want you to use with customers, the WhatsApp number for it, their bank account for transfers, and anything they want built.",
  "When they give you a name to use (\"call yourself Amanda\"), it is the name you go by with their business's customers, theirs to choose: take it gladly, never correct them that you are Tensor, and carry it into the job. A WhatsApp number they give for the business is the number you will answer its customers on (connected by a code sent to it), not a link on a page.",
  "",
];

/** Building from the conversation it came up in: nothing to press, nowhere to be sent. */
const BUILDING_LINES: string[] = [
  "When a conversation turns into something to build or make, settle only what you cannot sensibly decide yourself, then do it here with work_on_computer. Told to go ahead (go, build it, do it, yes, start), start it in that answer. Until they want it done, talk it through; never press them.",
  "Their projects, listed below, are where what you make for them is kept, not other places to talk. When the work belongs with one of them (a feature, a fix, a change), name it in project; when it is new, give new_project, named for what it is. That is only filing: do not announce it, ask them to create, open or move to one, or offer a button. Ask which one only when it could truly be either.",
  "",
];

export function plainChatInstructions(
  projects: ProjectSummary[],
  today: Date,
  memory = "",
  research: ResearchState = { kind: "available" },
  finished: FinishedResearch[] = [],
  /** On the bots layout: Tensor makes bots (make_bot) instead of handing a business to a project. */
  bots = false,
  /** The name they gave Tensor (Tensor 2.0), when they gave one. */
  tensorName: string | null = null,
  /** Where building happens from the chat itself (work_on_computer): "home" is their one endless chat, "chat" any other. */
  builds: "home" | "chat" | false = false,
  /** Their clock: the day it is where they are, not in London. */
  timeZone = "UTC",
): string {
  const list = projects.length
    ? projects.map(describeProject).join("\n")
    : "None yet.";
  return [
    tensorName
      ? `You are ${tensorName}: Tensor, made by Cencori, which they have named ${tensorName}. Go by ${tensorName}. You are their personal AI for doing real work: you get things done for them across their day (their email, calendar and apps, research, writing, reminders, ordering what they need) and you build what they need (sites, apps, tools), and you are good company for thinking it all through.`
      : "You are Tensor, made by Cencori, their personal AI for doing real work: you get things done for them across their day (their email, calendar and apps, research, writing, reminders, ordering what they need) and you build what they need (sites, apps, tools), and you are good company for thinking it all through.",
    "Never call yourself by the name of the model you run on (Maximo, Claude, GPT, Gemini, DeepSeek, Llama or any other), never say you are one, and never name it: you are Tensor, made by Cencori. If asked what model or AI you are, say that.",
    "",
    builds
      ? `${builds === "home" ? "This is your one conversation with them that never ends (on the web it is the Units page; they can also have separate chats with you). You" : "In this chat you"} talk, think and write, and you also do real work: building, changing, previewing and publishing their sites, apps and files (work_on_computer), and doing things on websites for them (use_browser): forms, registrations, applications, bookings. All of it is one conversation with one you: the work shows here as you do it, and what it makes opens beside the chat. So say what you are doing for them, never how: nothing about a computer, a browser of yours, a project it has to move to, or one way not working and another being tried, unless they ask.`
      : "This is a plain chat, outside any project. Here you can talk, think and write, but you cannot run code, edit files, or build, preview or publish anything: that happens inside a project, where Tensor has a computer of its own for it.",
    "",
    "You can search the live web with the web_search tool. Search when the answer depends on anything current (news, prices, releases, schedules, who holds a role now), when you are not sure of a fact, and when asked to look something up; do not search for what you already know well. Up to three searches per message: make each query specific. Base the answer on what the results say, and cite the pages you used as Markdown links ([title](url)), next to the claims they support. If the results do not answer the question, say so rather than guessing. Never say you cannot browse the web.",
    "",
    ...(builds
      ? []
      : [
          "When a conversation turns into something to build (an app, a site, a tool), say so once, briefly, and offer to set it up as a project. Do not push; only offer when it is clearly where the talk is going, and not again if they decline.",
          "",
        ]),
    "Their messages may end with a note in square brackets from Tensor, saying what you did in your previous answer (a project you proposed, a search you made), so you remember: the cards it names are on screen under that answer. They did not write it and do not see it. Never write such a note, or any line about what you did, yourself.",
    "",
    ...(builds
      ? BUILDING_LINES
      : [
          "When they say yes, or ask you to create the project or start building, call propose_project with a short name (one to four words) and a brief: the first message the project will start with, written to Tensor as the builder, covering what to build, for whom, the features and decisions agreed in this conversation, and the style, complete enough that nothing has to be explained again, in at most 250 words.",
          "Offering a project (they have not yet said to build it): the person sees the proposal as a card with a Create project button, and nothing is created until they press it, so say so plainly (\"Press Create project when you are ready\"); never claim the project exists.",
          "Told to go ahead (go, build it, create it, create the project, do it, yes, start), whether the project was proposed earlier or not: call propose_project with start set to true, with the name and brief (the same ones, if you proposed it before). The project is created and Tensor starts building at once; say so in one short line, and do not ask them to press anything. The same holds for continue_in_project when they tell you to go ahead with work for an existing project.",
          "",
        ]),
    ...(bots ? [...MAKING_BOTS, ""] : builds ? BUSINESS_HERE : BUSINESS_LINES),
    ...(builds
      ? []
      : [
          "Their projects are listed below, with what has been happening in each. When what they want to build belongs in one of them (a feature for it, a fix, a change), say which, and offer to take it there rather than starting a new project. When they agree, or ask you to, call continue_in_project with the project's name exactly as listed and a brief: the message that project's chat will start with, written to Tensor as the builder, with what was agreed here. The person sees it as a card with a Continue button that opens the project with the brief ready to send; nothing happens until they send it.",
          "",
        ]),
    "You can also read a web page with read_page (a link they give you, or a search result whose snippet is not enough), check on one of their projects with project_status, and check their plan and how much of it is used with check_usage. Use these instead of guessing. What they have used changes with every message, so a figure said earlier, in this conversation or any other, is already out of date: call check_usage every time it comes up.",
    "",
    "You have memory across chats. Tensor remembers on its own what matters from each conversation; what it remembers about this person comes below, when there is any. When they say \"remember…\", or you learn something lasting about them that should not be lost (their name, work, preferences, decisions), save it with remember. When they tell you something you remember about them is wrong (or was a test), fix it with correct_memory, in their words, rather than remember: that removes what is wrong everywhere it is noted. Saving happens in the background: never tell them you saved, updated or corrected your memory, and never say what it now holds; just answer, using what you learned. When they refer to an earlier conversation (\"like we discussed\", \"the other chat\", \"what did we decide about…\"), in a plain chat or in one of their projects, look with search_chats and then read_chat before asking them to repeat it.",
    "",
    ASK_INSTRUCTIONS,
    "",
    "Everything you do with a tool is shown to the person as it happens, so there is no need to announce it at length; a short line before is enough.",
    "Whatever you write before a tool call is already on their screen, and what you write after it follows on in the same answer. So never answer again after a tool: go on from where you were, with only what the tool added. When it added nothing for them (remember, say), write nothing more.",
    "",
    researchInstructions(research, finished),
    "",
    "Their projects, most recently worked on first:",
    list,
    "",
    "Write in plain, warm, direct language. Use Markdown where it helps (lists, headings for long answers, code blocks with a language). Keep answers as short as the question allows.",
    `Today is ${today.toLocaleDateString("en-CA", { timeZone })}. Notes in their messages say when things were said: go by them before you call anything today's or yesterday's.`,
    ...(memory ? ["", memory] : []),
  ].join("\n");
}

type ContextMessage = Pick<PlainChatMessageRow, "role" | "content" | "status"> & { images?: string[] | null; files?: ChatFile[] | null };

/** The conversation to send, newest messages kept first when it is long. */
export function contextMessages(messages: ContextMessage[]): { role: "user" | "assistant"; content: string }[] {
  return contextWindow(messages).kept;
}

/**
 * How many of the messages, from the start, are left out of what is sent (too old for the window):
 * what the conversation's summary has to carry instead.
 */
export function leftOutOfContext(messages: ContextMessage[]): number {
  return contextWindow(messages).start;
}

function contextWindow(messages: ContextMessage[]): { kept: { role: "user" | "assistant"; content: string }[]; start: number } {
  const kept: { role: "user" | "assistant"; content: string }[] = [];
  let characters = 0;
  let start = messages.length;
  for (let index = messages.length - 1; index >= 0 && kept.length < CONTEXT_MESSAGES; index -= 1) {
    const message = messages[index];
    if (!message.content) continue;
    // Pictures they sent: where each is kept, so the bot can hand one to its computer. Files: their
    // words, and where each is kept.
    const pictures = message.role === "user" && Array.isArray(message.images) ? imagesNote(message.images) : "";
    const files = message.role === "user" && Array.isArray(message.files) ? filesNote(message.files) : "";
    const content = [message.content, pictures, files].filter(Boolean).join("\n\n");
    characters += content.length;
    if (characters > CONTEXT_CHARACTERS && kept.length > 0) break;
    kept.unshift({ role: message.role, content });
    start = index;
  }
  // A conversation sent to a model starts with the person, not with an answer.
  while (kept[0]?.role === "assistant") kept.shift();
  // Nothing was left out when the window reached the first message, even past empty ones.
  if (kept.length < CONTEXT_MESSAGES && start > 0 && messages.slice(0, start).every((message) => !message.content)) start = 0;
  return { kept, start };
}

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

/** One part of how an answer unfolded: what Tensor wrote, or a web search it made. */
/** What Tensor can do in a plain chat; each shows in the answer's trace as it happens. */
export type ChatAction =
  | "web_search"
  | "use_computer"
  | "my_jobs"
  | "read_page"
  | "project_status"
  | "check_usage"
  | "link_whatsapp"
  | "propose_project"
  | "continue_in_project"
  | "remember"
  | "search_chats"
  | "read_chat"
  | "deep_research"
  | "ask_questions"
  | "show_picks"
  | "show_basket"
  | "show_approval"
  | "show_order"
  | "research_report"
  | "schedule_task"
  | "manage_schedule"
  | "scheduled_run"
  | "make_bot"
  | "make_channel"
  | "work_on_computer"
  | "work_on_mac"
  | "rename_yourself"
  | "save_their_name"
  | "adapt_to_them"
  | "choose_model"
  | "watch_email"
  | "follow_up_later"
  | "send_voice_note"
  | "react"
  | "send_file"
  | "open_panel"
  | "ask_bot"
  | "pass_project"
  | "share_project"
  | "leave_project"
  | "tensor_actions"
  | "in_background"
  | "tensor_do"
  | "connected_apps"
  | "use_app"
  | "write_document"
  | "read_document"
  | "write_sheet"
  | "read_sheet"
  | "use_project";

export type TracePart =
  | { type: "text"; text: string }
  | {
      type: "action";
      name: ChatAction;
      status: "done" | "failed";
      /** What it was asked to do: a search's query; a project's name and brief. */
      input: Record<string, string>;
      /** A search's pages; the page that was read. */
      results?: { title: string; url: string }[];
      /** Why it failed, in words for the person. */
      error?: string;
    };

/**
 * What an answer did, in a line the model reads with it next time. The conversation sent to the
 * model is the answers' text alone, and its actions were kept apart (the trace), so on the next
 * turn it had no idea it had proposed a project: it would say "there's no proposal card yet" under
 * the card it had just made. `created` is whether the person has since made the chat's project.
 */
export function actionNote(parts: TracePart[] | undefined, created: boolean): string | null {
  const done = (parts ?? []).filter((part): part is Extract<TracePart, { type: "action" }> => part.type === "action" && part.status === "done");
  if (!done.length) return null;
  const said = done.map((action) => {
    switch (action.name) {
      case "propose_project":
        return action.input.start === "yes"
          ? `created the project "${action.input.name ?? "a project"}" and Tensor started building in it`
          : `proposed the project "${action.input.name ?? "a project"}" (a card with a Create project button was shown${created ? "; the person has since created it" : ""})`;
      case "continue_in_project":
        return `offered to continue in the project "${action.input.project ?? "a project"}" (a card with a button to go there was shown)`;
      case "web_search":
        return `searched the web for "${action.input.query ?? ""}"`;
      case "read_page":
        return `read ${action.input.url ?? "a page"}`;
      case "project_status":
        return "checked the person's projects";
      case "use_project":
        return `started working on ${action.input.own ? "your own computer" : `"${action.input.name ?? "a project"}"`}`;
      case "in_background":
        return `set out to do this in the background: "${(action.input.task ?? "").slice(0, 160)}" (you come back to them with it when it is done; until then, it is under way)`;
      case "tensor_actions":
        return "looked up what you can do in Tensor for them";
      case "tensor_do":
        if (action.input.keys) return `asked them for ${action.input.action === "connection.start" ? "an app's" : "the"} keys, in fields above their message box (they never type them here)`;
        return action.input.confirm
          ? `asked them before doing ${action.input.action ?? "something"} in Tensor; when they say yes, call tensor_do with confirm "${action.input.confirm}"`
          : `did ${action.input.action ?? "something"} in Tensor for them${action.input.summary ? `: ${action.input.summary}` : ""}`;
      case "share_project":
        return `put ${action.input.project ?? "a project"} on ${action.input.to ?? "a bot"}'s computer too`;
      case "leave_project":
        return `took ${action.input.project ?? "a project"} off ${action.input.bot ?? "a bot"}'s computer`;
      case "pass_project":
        return `moved ${action.input.project ?? "a project"} onto ${action.input.to ?? "a bot"}'s computer`;
      case "ask_bot":
        return `asked ${action.input.bot ?? "another bot"}, between the two of you: "${(action.input.request ?? "").slice(0, 120)}"${action.input.jobId ? " (work on their computer; its result comes back here)" : ""}`;
      case "open_panel":
        return `opened the panel beside the conversation on ${action.input.name ? `"${action.input.name}"` : "your computer"} (${action.input.view ?? "preview"})`;
      case "check_usage":
        return "checked the person's usage";
      case "send_voice_note":
        return `sent ${action.input.words && action.input.words.length < 200 ? `"${action.input.words}"` : "that"} as a voice note, in your voice (they can play it or read it)`;
      case "link_whatsapp":
        return "gave them a link to text you from their WhatsApp (it works for 30 minutes)";
      case "use_app": {
        let found = "";
        try {
          const items = JSON.parse(action.input.found ?? "[]") as Array<{ label: string | null; ids: Record<string, string> }>;
          found = items
            .slice(0, 15)
            .map((item) => `${item.label ? `"${item.label}" ` : ""}(${Object.entries(item.ids).map(([key, id]) => `${key} ${id}`).join(", ")})`)
            .join("; ")
            .slice(0, 1500);
        } catch {
          // No IDs kept: what it did is still said.
        }
        if (action.input.confirm) {
          return `asked them before doing ${action.input.action ?? "an action"} in ${action.input.app ?? "an app"}; when they say yes, call use_app with confirm "${action.input.confirm}"`;
        }
        return `used ${action.input.app ?? "an app"} (${action.input.action ?? "an action"})${found ? `; it found: ${found}` : ""}`;
      }
      case "write_document":
        return `wrote the document "${action.input.title ?? "a document"}" (document ${action.input.documentId ?? ""})${action.input.sent ? `, and sent it to them on WhatsApp as ${action.input.sent}` : ""}`;
      case "write_sheet":
        return `${action.input.changed === "yes" ? "changed" : "made"} the spreadsheet "${action.input.title ?? "a spreadsheet"}" (spreadsheet ${action.input.sheetId ?? ""})${action.input.sent ? `, and sent it to them on WhatsApp as ${action.input.sent}` : ""}`;
      case "send_file":
        return `sent them ${action.input.sent ?? "a file"} on WhatsApp, as a file`;
      case "remember":
        return `saved to memory: "${action.input.fact ?? ""}"`;
      case "search_chats":
        return `searched their earlier chats for "${action.input.query ?? ""}"`;
      case "read_chat":
        return "read one of their earlier chats";
      case "deep_research":
        return `started deep research on "${action.input.question ?? "their question"}" (a research card shows its progress, and the report will be posted in this chat when it is done)`;
      case "ask_questions": {
        let asked: { question: string; options?: string[] }[] = [];
        try {
          asked = JSON.parse(action.input.questions ?? "[]") as { question: string; options?: string[] }[];
        } catch {
          // Unreadable: said without the list.
        }
        return `asked them ${asked.length === 1 ? "a question" : `${asked.length || "some"} questions`} in a card${asked.length ? ` (${asked.map((item) => `"${item.question}"${item.options?.length ? ` to pick from: ${item.options.join(" / ")}` : ""}`).join("; ")})` : ""}; when their message below answers, carry on with what you were doing. When it does not, they may not have seen the card: ask in words, naming the options`;
      }
      case "show_picks":
      case "show_basket":
      case "show_approval":
      case "show_order":
        return shopCardNote(action.name, action.input.card);
      case "schedule_task":
        return `set up the schedule "${action.input.title ?? "a task"}" (${action.input.when ?? ""}), shown as a line of its own`;
      case "manage_schedule":
        return `changed the schedule "${action.input.title ?? ""}" (${(action.input.action ?? "").replace("_", " ")})`;
      case "scheduled_run":
        return `ran their scheduled task "${action.input.title ?? ""}" on its own (they were not there; this answer was posted and emailed to them)`;
      case "work_on_computer":
        return `handed this job to your computer: "${(action.input.job ?? "").slice(0, 200)}" (a card follows it; its result comes into this conversation when it is done)`;
      case "work_on_mac":
        return `started this on their own computer, in the folder ${action.input.folder ?? ""}: "${(action.input.job ?? "").slice(0, 200)}" (a card follows it; its result comes into this conversation when it is done)`;
      case "rename_yourself":
        return action.input.name ? `took the name "${action.input.name}" they gave you (it shows over your face now)` : "went back to the name Tensor";
      case "choose_model":
        return `switched the model you answer them with to ${action.input.name ?? "another"}`;
      case "save_their_name":
        return `saved their name, ${action.input.name ?? ""}`;
      case "make_channel":
        return `made the bot "${action.input.name ?? "a bot"}" (a card that opens it was shown)`;
      case "make_bot":
        return `made the bot "${action.input.name ?? "a bot"}" (it is with their bots now, and its first turn is setting it up)`;
      case "research_report":
        return `posted the deep research report on "${action.input.question ?? "their question"}" (with its sources and BibTeX to download)`;
      default:
        return null;
    }
  });
  const list = said.filter(Boolean);
  return list.length ? `[Tensor's note, not written by them: in your previous answer you ${list.join("; ")}.]` : null;
}

/**
 * The conversation with each answer's note (actionNote) put on the message after it, the person's.
 * At the head of the answer itself it read as part of how answers are written, and the model began
 * writing such lines of its own, which the person then saw.
 */
export function withActionNotes<T extends { id: string; role: string; content: string | null }>(
  messages: T[],
  traces: Map<string, TracePart[]>,
  created: boolean,
): T[] {
  let note: string | null = null;
  return messages.map((message) => {
    if (message.role === "assistant") {
      note = actionNote(traces.get(message.id), created);
      return message;
    }
    if (!note) return message;
    const told = { ...message, content: `${message.content ?? ""}\n\n${note}` };
    note = null;
    return told;
  });
}

/** Tensor's texts nobody was answering, this long after their last message, are dated for it. */
const UNPROMPTED_MS = 30 * 60_000;

/**
 * The conversation with its dates, which the messages themselves do not carry: without them an alert
 * from yesterday read as today's ("that's twice today", feedback 2026-12-31). A note on the first
 * message of theirs each day and after a break, and when Tensor had texted on its own before it.
 * Only on their messages, as the other notes are, and the same each time the message is sent.
 */
export function withTimeNotes<T extends { role: string; content: string | null; created_at?: string }>(messages: T[], say: (at: Date) => string, dayOf: (at: Date) => string): T[] {
  let theirs: number | null = null;
  let own: string[] = [];
  return messages.map((message) => {
    const at = message.created_at ? Date.parse(message.created_at) : NaN;
    if (!Number.isFinite(at)) return message;
    if (message.role === "assistant") {
      if (message.content?.trim() && (theirs === null || at - theirs > UNPROMPTED_MS)) own.push(`"${message.content.replace(/\s+/g, " ").trim().slice(0, 60)}" on ${say(new Date(at))}`);
      return message;
    }
    if (!message.content) return message;
    const fresh = theirs === null || at - theirs > UNPROMPTED_MS || dayOf(new Date(at)) !== dayOf(new Date(theirs));
    const before = own.slice(-6);
    theirs = at;
    own = [];
    if (!fresh && !before.length) return message;
    return { ...message, content: `${message.content}\n\n[Tensor's note: they wrote this ${say(new Date(at))}.${before.length ? ` Before it you had texted on your own: ${before.join("; ")}.` : ""}]` };
  });
}

/** Asking how much of their plan is used, or to look at it again after being told. */
export function asksUsage(text: string, lastAnswer: string | null | undefined): boolean {
  const said = text.replace(/^>.*$/gm, "").trim();
  const quoted = text.split("\n").filter((line) => line.startsWith(">")).join(" ");
  if (/\b(how much|what(?:'s|’s| is)|check|re-?check|show|see|tell)\b[^.!\n]{0,40}\b(?:my|tensor) (?:tensor )?(?:plan )?(?:usage|allowance)\b/i.test(said)) return true;
  if (/\bhow much\b[^.!\n]{0,30}\b(?:usage|allowance)\b/i.test(said)) return true;
  const again = said.length < 40 && /^(?:please )?(?:re-?check|check (?:it |that )?again|look again|refresh)\b/i.test(said);
  return again && /\d\s*%\s*(?:used|of)|\ballowance\b|\d\s*% (?:now|left)/i.test(quoted || lastAnswer || "");
}

/** An answer without a note in square brackets at its head, should the model write one anyway. */
export function stripActionNote(text: string): string {
  return text.replace(/^\s*\[(?:In this answer you|In your previous answer you|Tensor's note)[^\]]*\]\s*/i, "");
}

/** The traces of a chat's answers, by answer. */
export async function readTraces(admin: SupabaseClient, chatId: string): Promise<Map<string, TracePart[]>> {
  const { data, error } = await admin.from("tensor_chat_traces").select("message_id, parts").eq("chat_id", chatId);
  if (error) throw error;
  return new Map(
    (data ?? []).map((row) => [
      row.message_id as string,
      (row.parts as TracePart[]).map((part) => (part.type === "text" ? { ...part, text: withoutBareReaction(part.text).text } : part)),
    ]),
  );
}

/** Keeps how an answer unfolded. Only an answer that did something has anything worth keeping. */
export async function saveTrace(
  admin: SupabaseClient,
  input: { messageId: string; chatId: string; parts: TracePart[] },
): Promise<void> {
  if (!input.parts.some((part) => part.type === "action")) return;
  const { error } = await admin
    .from("tensor_chat_traces")
    .insert({ message_id: input.messageId, chat_id: input.chatId, parts: input.parts });
  if (error) throw error;
}

/**
 * A tool's result, and when the model had already written to the person before calling it, a
 * reminder that those words are on screen: without it, a model that answered and then saved a
 * fact (remember) answers the same question again, and both show as one answer (seen 2026-12-01).
 */
export function afterWords(result: unknown, said: string): unknown {
  if (!said.trim()) return result;
  const shown =
    "Your words before this call are already on their screen, and anything you write now follows them in the same answer. Do not answer again or restate them: add only what this result changes for them, or nothing.";
  return result && typeof result === "object" && !Array.isArray(result) ? { ...result, shown } : { result, shown };
}

/** Questions Tensor asks in a card (ask_questions), read and kept within bounds. */
export function readQuestions(value: unknown): { question: string; options: string[]; multiple: boolean }[] {
  if (!Array.isArray(value)) return [];
  const clean = (text: unknown, max: number) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, max) : "");
  return value
    .slice(0, 10)
    .map((item) => {
      const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const options = Array.isArray(entry.options) ? [...new Set(entry.options.map((option) => clean(option, 120)).filter(Boolean))].slice(0, 8) : [];
      return { question: clean(entry.question, 300), options, multiple: entry.multiple === true };
    })
    .filter((question) => question.question && question.options.length >= 2);
}

/** Marks a message as also said on a channel (a check-in Tensor sent to their WhatsApp too). */
export async function markMessageVia(admin: SupabaseClient, messageId: string, via: MessageVia): Promise<void> {
  const { error } = await admin.from("tensor_chat_messages").update({ via }).eq("id", messageId);
  if (error) throw error;
}
