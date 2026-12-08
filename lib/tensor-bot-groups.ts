import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import type { Bot } from "@/lib/tensor-bots";
import type { PlainChatMessageRow } from "@/lib/tensor-chats";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Groups of bots (database/brimble/6900_tensor_bot_groups.sql): a conversation of the person's
 * with several of their bots at once. Nobody leads: what they say is answered by the bots it is
 * for, in plain words ("Eve and Gen, sort out the landing page"; "everyone"); with nobody named,
 * by the one best placed to. Each bot answers as itself, through the conversation's own route
 * (its tools, its computer), seeing what the others said there, and its message says it is its.
 * A bot that hands something to another member by name is answered by that one next.
 */

const GROUPS = "tensor_bot_groups";
const MEMBERS = "tensor_bot_group_members";
/** The most bots that answer one message, follow-ups included. */
const MAX_TURNS = 4;
const ROUTER_MODEL = "maximo-atlas-1.5";

export type GroupMember = { id: string; name: string; role: string | null; avatar: unknown; kind: string };
export type Group = { id: string; name: string; chatId: string; members: GroupMember[]; updatedAt: string };

async function membersOf(admin: Admin, groupIds: string[]): Promise<Map<string, GroupMember[]>> {
  const out = new Map<string, GroupMember[]>();
  if (!groupIds.length) return out;
  const { data } = await admin.from(MEMBERS).select("group_id, bot_id, added_at").in("group_id", groupIds).order("added_at", { ascending: true });
  const rows = (data ?? []) as Array<{ group_id: string; bot_id: string }>;
  const ids = [...new Set(rows.map((row) => row.bot_id))];
  const { data: bots } = ids.length
    ? await admin.from("tensor_bots").select("id, name, role, avatar, kind").in("id", ids).is("archived_at", null)
    : { data: [] };
  const byId = new Map(((bots ?? []) as GroupMember[]).map((bot) => [bot.id, bot]));
  for (const row of rows) {
    const bot = byId.get(row.bot_id);
    if (bot) out.set(row.group_id, [...(out.get(row.group_id) ?? []), bot]);
  }
  return out;
}

type GroupRow = { id: string; name: string; chat_id: string; updated_at: string };

function groupOf(row: GroupRow, members: Map<string, GroupMember[]>): Group {
  return { id: row.id, name: row.name, chatId: row.chat_id, members: members.get(row.id) ?? [], updatedAt: row.updated_at };
}

export async function listGroups(admin: Admin, userId: string): Promise<Group[]> {
  const { data, error } = await admin.from(GROUPS).select("id, name, chat_id, updated_at").eq("user_id", userId).is("archived_at", null).order("updated_at", { ascending: false });
  if (error) throw error;
  const rows = (data ?? []) as GroupRow[];
  const members = await membersOf(admin, rows.map((row) => row.id));
  return rows.map((row) => groupOf(row, members));
}

export async function readGroup(admin: Admin, userId: string, id: string): Promise<Group | null> {
  const { data } = await admin.from(GROUPS).select("id, name, chat_id, updated_at").eq("user_id", userId).eq("id", id).is("archived_at", null).maybeSingle();
  if (!data) return null;
  return groupOf(data as GroupRow, await membersOf(admin, [(data as GroupRow).id]));
}

/** The group whose conversation a chat is, if it is one. */
export async function groupOfChat(admin: Admin, userId: string, chatId: string): Promise<Group | null> {
  const { data } = await admin.from(GROUPS).select("id, name, chat_id, updated_at").eq("user_id", userId).eq("chat_id", chatId).is("archived_at", null).maybeSingle();
  if (!data) return null;
  return groupOf(data as GroupRow, await membersOf(admin, [(data as GroupRow).id]));
}

/** Only their own bots, of those named. */
async function theirBots(admin: Admin, userId: string, ids: unknown): Promise<string[]> {
  const wanted = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string").slice(0, 20) : [];
  if (!wanted.length) return [];
  const { data } = await admin.from("tensor_bots").select("id").eq("user_id", userId).is("archived_at", null).in("id", wanted);
  return ((data ?? []) as Array<{ id: string }>).map((row) => row.id);
}

export async function createGroup(admin: Admin, userId: string, input: { name: unknown; bots: unknown }): Promise<{ ok: true; group: Group } | { ok: false; error: string }> {
  const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim().slice(0, 60) : "";
  if (!name) return { ok: false, error: "Give the group a name." };
  const bots = await theirBots(admin, userId, input.bots);
  if (bots.length < 2) return { ok: false, error: "A group needs at least two of their bots." };
  const { createPlainChat } = await import("@/lib/tensor-chats");
  const chat = await createPlainChat(admin, userId, name);
  const { data, error } = await admin.from(GROUPS).insert({ user_id: userId, name, chat_id: chat.id }).select("id, name, chat_id, updated_at").single();
  if (error) throw error;
  const row = data as GroupRow;
  const { error: added } = await admin.from(MEMBERS).insert(bots.map((bot) => ({ group_id: row.id, bot_id: bot })));
  if (added) throw added;
  return { ok: true, group: groupOf(row, await membersOf(admin, [row.id])) };
}

export async function updateGroup(admin: Admin, userId: string, id: string, input: { name?: unknown; add?: unknown; remove?: unknown }): Promise<{ ok: true; group: Group } | { ok: false; error: string }> {
  const group = await readGroup(admin, userId, id);
  if (!group) return { ok: false, error: "That group was not found." };
  if (typeof input.name === "string") {
    const name = input.name.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!name) return { ok: false, error: "Give the group a name." };
    await admin.from(GROUPS).update({ name, updated_at: new Date().toISOString() }).eq("id", id);
    await admin.from("tensor_chats").update({ title: name }).eq("id", group.chatId);
  }
  const add = await theirBots(admin, userId, input.add);
  if (add.length) await admin.from(MEMBERS).upsert(add.map((bot) => ({ group_id: id, bot_id: bot })), { onConflict: "group_id,bot_id" });
  const remove = Array.isArray(input.remove) ? input.remove.filter((one): one is string => typeof one === "string") : [];
  if (remove.length) {
    const left = group.members.filter((member) => !remove.includes(member.id)).length + add.length;
    if (left < 2) return { ok: false, error: "A group needs at least two bots." };
    await admin.from(MEMBERS).delete().eq("group_id", id).in("bot_id", remove);
  }
  return { ok: true, group: (await readGroup(admin, userId, id))! };
}

export async function deleteGroup(admin: Admin, userId: string, id: string): Promise<boolean> {
  const group = await readGroup(admin, userId, id);
  if (!group) return false;
  await admin.from(GROUPS).update({ archived_at: new Date().toISOString() }).eq("id", id);
  await admin.from("tensor_chats").delete().eq("id", group.chatId).eq("user_id", userId);
  return true;
}

// ---------------------------------------------------------------------------------------------
// A bot's turn in the group

/**
 * The group's conversation as one bot sees it: their words as theirs, its own as its answers, and
 * each other bot's with its name, as something said to it in the group.
 */
export function groupContext<T extends Pick<PlainChatMessageRow, "role" | "content" | "status"> & { bot_id?: string | null }>(
  messages: T[],
  group: Group,
  selfId: string,
): Pick<PlainChatMessageRow, "role" | "content" | "status">[] {
  const names = new Map(group.members.map((member) => [member.id, member.name]));
  return messages.map((message) => {
    if (message.role === "user") return { role: "user" as const, content: message.content, status: message.status };
    if (message.bot_id === selfId) return { role: "assistant" as const, content: message.content, status: message.status };
    return { role: "user" as const, content: `[${names.get(message.bot_id ?? "") ?? "Another bot"}, in the group:] ${message.content}`, status: message.status };
  });
}

/**
 * What a bot is told first, answering in a group: where it is and with whom (their owner by name,
 * the other bots and what they do), who has already answered what was just said and how, and how a
 * group chat goes. Without it a bot answers as in its one-to-one conversation, beside the others,
 * saying what they said.
 */
export function groupInstructions(
  group: Group,
  bot: Bot,
  context: { owner?: string | null; answered?: { name: string; text: string }[] } = {},
): string {
  const others = group.members.filter((member) => member.id !== bot.id).map((member) => (member.role ? `${member.name} (${member.role})` : member.name));
  const owner = context.owner?.trim() || null;
  const answered = context.answered ?? [];
  return [
    `You are ${bot.name}, in a group chat called "${group.name}" with ${owner ?? "the person you all work for"} and their other bots: ${others.join(", ")}. It is a group text among colleagues, not your one-to-one conversation with them.${owner ? ` Their name is ${owner}; call them that and nothing else.` : ""}`,
    answered.length
      ? `Already answered what they just said: ${answered.map((one) => `${one.name}: "${one.text.replace(/\s+/g, " ").slice(0, 300)}"`).join("; ")}. Build on it, as people do in a group: react to them by name, agree or disagree, add what is yours, or hand off. Never say again what they said, in other words or the same ones.`
      : "You are the first to answer what they just said.",
    "Be brief, as people are in a group chat: a line or two, unless there is real work to report. Do not mention your computer, your status or what is running unless they ask. When there is nothing for you to add, a few words are enough. No em dashes. When what they said is unfinished or unclear (\"we want to plan\"), ask the one short question that moves it on rather than guess.",
    "To hand something to another bot here, say it to them by name (\"Gen, can you take the payments?\"); they answer next. Do not speak for them.",
  ].join("\n\n");
}

/** Their first name, as their profile has it, for the bots to call them by in a group. */
export async function ownerName(admin: Admin, userId: string): Promise<string | null> {
  const { readProfileRow } = await import("@/lib/tensor-profile");
  const row = await readProfileRow(admin, userId).catch(() => null);
  const first = typeof row?.first_name === "string" ? row.first_name.trim() : "";
  if (first) return first;
  const { adminUsers } = await import("@/lib/auth/admin-users");
  const { data } = await adminUsers.getUserById(userId).catch(() => ({ data: null }));
  const meta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
  const full = typeof meta.full_name === "string" ? meta.full_name : typeof meta.name === "string" ? meta.name : "";
  return full.trim().split(/\s+/)[0] || null;
}

/** The other bots' answers to what they said last, in this group: who said what this round. */
export function answeredThisRound(history: { role: string; content: string; bot_id?: string | null }[], group: Group, selfId: string): { name: string; text: string }[] {
  const names = new Map(group.members.map((member) => [member.id, member.name]));
  let last = -1;
  history.forEach((message, index) => {
    if (message.role === "user") last = index;
  });
  return history
    .slice(last + 1)
    .filter((message) => message.role === "assistant" && message.bot_id && message.bot_id !== selfId && message.content.trim())
    .map((message) => ({ name: names.get(message.bot_id!) ?? "Another bot", text: message.content }));
}

type Turn = { role: "user" | "assistant"; content: string; bot_id?: string | null };

/**
 * Those they @ by name, in the order written: @all (or @everyone) for every bot, @Eve for Eve. Null
 * when nobody is @'d, and what they said is read as plain words.
 */
export function mentioned(group: Group, text: string): string[] | null {
  if (/(^|\s)@(all|everyone|everybody)\b/i.test(text)) return group.members.map((member) => member.id).slice(0, MAX_TURNS);
  const found: { at: number; id: string }[] = [];
  for (const member of group.members) {
    const at = text.search(new RegExp(`(^|[\\s(])@${escape(member.name)}\\b`, "i"));
    if (at >= 0) found.push({ at, id: member.id });
  }
  return found.length ? found.sort((a, b) => a.at - b.at).map((one) => one.id) : null;
}

/**
 * The bot whose message they replied to: a reply starts with the message quoted ("> …", the apps'
 * reply), matched to the latest message of a bot in the group that begins the same way. Null when
 * it is not a reply to one of the bots.
 */
export function repliedTo(group: Group, text: string, recent: Turn[]): string | null {
  const quote = /^((?:>[^\n]*\n?)+)/.exec(text)?.[1];
  if (!quote) return null;
  const said = quote
    .split("\n")
    .map((line) => line.replace(/^>\s?/, ""))
    .join("\n")
    .replace(/…$/, "")
    .trim()
    .slice(0, 80);
  if (!said) return null;
  const members = new Set(group.members.map((member) => member.id));
  const match = [...recent].reverse().find((turn) => turn.role === "assistant" && turn.bot_id && members.has(turn.bot_id) && turn.content.trim().startsWith(said));
  return match?.bot_id ?? null;
}

/** Which bots answer what they said, in order: those @'d, the one replied to, those it is for in plain words, or the one best placed. */
async function chooseSpeakers(userId: string, group: Group, text: string, recent: Turn[]): Promise<string[]> {
  const tagged = mentioned(group, text);
  if (tagged) return [...new Set(tagged)].slice(0, MAX_TURNS);
  // A reply to one of them: that one answers, as a person replied to does.
  const replied = repliedTo(group, text, recent);
  if (replied) return [replied];
  const { serverChatCall } = await import("@/lib/tensor-helper-call");
  const names = new Map(group.members.map((member) => [member.id, member.name]));
  const roster = group.members.map((member) => `- ${member.name}${member.role ? `: ${member.role}` : ""}`).join("\n");
  const transcript = recent
    .slice(-6)
    .map((turn) => `${turn.role === "user" ? "Them" : (names.get(turn.bot_id ?? "") ?? "A bot")}: ${turn.content.replace(/\s+/g, " ").slice(0, 300)}`)
    .join("\n");
  const reply = await serverChatCall(
    userId,
    {
      model: ROUTER_MODEL,
      max_tokens: 120,
      messages: [
        {
          role: "system",
          content: `You decide which bots in a group conversation answer the person's newest message. The bots:\n${roster}\n\nAnswer with JSON only: {"answer": ["Name", ...]}. Those it names or is clearly said to, in the order said; everyone for "all of you", "everyone", "guys" and the like; with nobody named, the one bot best placed to answer, from their roles and the conversation so far (whoever was just talking to them, for a reply). At most ${MAX_TURNS}.`,
        },
        { role: "user", content: `${transcript ? `Conversation so far:\n${transcript}\n\n` : ""}Newest message from them: ${text.slice(0, 2000)}` },
      ],
    },
    { route: "bot-group-route" },
  ).catch(() => null);
  const byName = new Map(group.members.map((member) => [member.name.toLowerCase(), member.id]));
  let chosen: string[] = [];
  try {
    const parsed = JSON.parse((reply?.content ?? "").replace(/^[^{]*/, "").replace(/[^}]*$/, "")) as { answer?: unknown };
    chosen = (Array.isArray(parsed.answer) ? parsed.answer : [])
      .map((name) => (typeof name === "string" ? byName.get(name.trim().toLowerCase()) : undefined))
      .filter((id): id is string => Boolean(id));
  } catch {
    // Unreadable: whoever is named in the message, else the first of them.
  }
  if (!chosen.length) chosen = group.members.filter((member) => new RegExp(`\\b${escape(member.name)}\\b`, "i").test(text)).map((member) => member.id);
  if (!chosen.length && group.members[0]) chosen = [group.members[0].id];
  return [...new Set(chosen)].slice(0, MAX_TURNS);
}

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Members a bot's answer hands something to by name ("Gen, can you…", "@Gen"), not yet heard this round. */
function handedTo(group: Group, answer: string, selfId: string, heard: Set<string>): string[] {
  return group.members
    .filter((member) => member.id !== selfId && !heard.has(member.id))
    .filter((member) => new RegExp(`(^|[\\s(])@?${escape(member.name)}[,:!?]|@${escape(member.name)}\\b`, "i").test(answer))
    .map((member) => member.id);
}

export type GroupEvent =
  | { type: "message"; message: ReturnType<typeof import("@/lib/tensor-chats").plainMessageJson> }
  | { type: "turn"; botId: string }
  | { type: "delta"; botId: string; text: string }
  | { type: "done"; botId: string; message: unknown }
  | { type: "error"; botId?: string; error: string };

/**
 * What they said in the group, kept, and answered: each bot it is for in turn, through the
 * conversation's own route as that bot, its words passed on as they come.
 */
export async function answerInGroup(admin: Admin, userId: string, group: Group, text: string, emit: (event: GroupEvent) => void): Promise<void> {
  const [{ addPlainMessage, plainMessageJson, readPlainMessages, updatePlainChat }, { readTensorCloudConfig, signGroupToken }, { NextRequest }, route] = await Promise.all([
    import("@/lib/tensor-chats"),
    import("@/lib/tensor-cloud"),
    import("next/server"),
    import("@/app/api/tensor/chats/[chatId]/messages/route"),
  ]);
  const cloud = readTensorCloudConfig();
  if (!cloud) return emit({ type: "error", error: "Groups are not available here yet." });
  const before = await readPlainMessages(admin, group.chatId);
  const saved = await addPlainMessage(admin, { chatId: group.chatId, userId, role: "user", content: text });
  emit({ type: "message", message: plainMessageJson(saved) });
  await updatePlainChat(admin, group.chatId, { touch: true }).catch(() => undefined);
  await admin.from(GROUPS).update({ updated_at: new Date().toISOString() }).eq("id", group.id);

  // Those it is for answer together, as people in a group do: each as soon as it has something,
  // in the order they finish. Whoever they hand something to by name answers next, together too.
  const heard = new Set<string>();
  const turn = async (botId: string): Promise<string> => {
    emit({ type: "turn", botId });
    const token = signGroupToken({ userId, chatId: group.chatId, botId }, cloud.taskTokenSecret);
    const response = await route.POST(
      new NextRequest(`http://localhost/api/tensor/chats/${group.chatId}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ content: "(group)" }),
      }),
      { params: Promise.resolve({ chatId: group.chatId }) },
    ).catch((failure: unknown) => {
      console.error(`[Tensor Groups] A turn of bot ${botId} broke off`, failure);
      return null;
    });
    if (!response?.ok || !response.body) {
      // What the route said, when it said something: the reason is the person's to know.
      const said = response ? ((await response.json().catch(() => null)) as { error?: string; code?: string } | null) : null;
      console.error(`[Tensor Groups] A turn of bot ${botId} was refused (${response?.status ?? "no answer"}): ${said?.code ?? ""} ${said?.error ?? ""}`);
      emit({ type: "error", botId, error: said?.error ?? "It could not answer just now." });
      return "";
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffered = "";
    let answer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, newline).trim();
        buffered = buffered.slice(newline + 1);
        if (!line) continue;
        try {
          const event = JSON.parse(line) as { type?: string; text?: string; message?: { content?: string }; error?: string };
          if (event.type === "delta" && typeof event.text === "string") emit({ type: "delta", botId, text: event.text });
          else if (event.type === "done") {
            answer = event.message?.content ?? "";
            emit({ type: "done", botId, message: event.message });
          } else if (event.type === "error") {
            console.error(`[Tensor Groups] A turn of bot ${botId} failed: ${event.error ?? ""}`);
            emit({ type: "error", botId, error: event.error ?? "It could not answer." });
          }
        } catch {
          // Not a line of the stream's.
        }
      }
    }
    return answer;
  };

  let wave = await chooseSpeakers(userId, group, text, before);
  while (wave.length && heard.size < MAX_TURNS) {
    const now = [...new Set(wave)].filter((botId) => !heard.has(botId)).slice(0, MAX_TURNS - heard.size);
    if (!now.length) break;
    for (const botId of now) heard.add(botId);
    const answers = await Promise.all(now.map((botId) => turn(botId)));
    // Handed to another member by name: those answer next.
    wave = answers.flatMap((answer, index) => (answer ? handedTo(group, answer, now[index]!, heard) : []));
  }
}

export function groupJson(group: Group) {
  return {
    id: group.id,
    name: group.name,
    chatId: group.chatId,
    members: group.members.map((member) => ({ id: member.id, name: member.name, role: member.role, avatar: member.avatar, kind: member.kind })),
    updatedAt: group.updatedAt,
  };
}
