import "server-only";

import { randomUUID } from "node:crypto";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { readPage, searchTheWeb } from "@/lib/tensor-chat-web";
import { serverChatCall, type ServerChatReply } from "@/lib/tensor-helper-call";
import { answerMemoryNote, readChat, rememberFact, searchChats } from "@/lib/tensor-memory";
import { beginResearch } from "@/lib/tensor-research-begin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Tensor talking in a Dayroom room that has no project yet (lib/tensor-dayroom-inbox.ts): there is
 * no project machine to work on, so it answers as Tensor's plain chats do, with their tools: the
 * live web, a page, deep research (its bottom line posted in the thread when done) and, for the
 * person who brought Tensor in, their memory and earlier chats. It is billed like a chat message,
 * to that person's plan.
 *
 * What it ends with: words for the thread; nothing (a thanks, an "ok"); the project they named;
 * or work, which waits for a project.
 */

/** The chat model, as plain chats use. */
const ROOM_MODEL = "maximo-atlas-1.5";
const ANSWER_MAX_TOKENS = 2048;
/** Model calls in one answer; the last has no tools, so it can only answer. */
const MAX_ROUNDS = 4;
const MAX_SEARCHES = 3;
const MAX_READS = 3;

export type RoomProject = { id: string; name: string };
export type RoomLine = { who: string; said: string };

export type RoomChatInput = {
  userId: string;
  /** Who wrote, as Dayroom names them, and whether that is the person who brought Tensor in. */
  author: string | null;
  isOwner: boolean;
  owner: string | null;
  message: string;
  thread: RoomLine[];
  projects: RoomProject[];
  /** "#studio in the Cencori workspace". */
  where: string;
  memory: string;
  /** The thread, for research started here: "dayroom:<installation>:<room>:<root>". */
  elsewhere: string;
};

export type RoomChatAnswer =
  | { kind: "say"; text: string }
  | { kind: "nothing" }
  | { kind: "use"; project: RoomProject; text: string | null }
  | { kind: "work" };

type Tool = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };

const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): Tool => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});

const ALWAYS: Tool[] = [
  tool(
    "web_search",
    "Search the live web. Use it for anything current (news, prices, releases, events, people's current roles), for facts you are not sure of, and when asked to look something up. Returns titles, links and snippets.",
    { query: { type: "string", description: "What to search for, as you would type it into a search engine." } },
    ["query"],
  ),
  tool(
    "read_page",
    "Read a web page: a link someone gave, or a search result whose snippet is not enough. Returns its title and text.",
    { url: { type: "string", description: "The page's full address, starting with https://." } },
    ["url"],
  ),
  tool(
    "deep_research",
    "Start a deep research run on a question: Tensor reads the real papers and sources, checks every citation, and writes a sourced report. It takes ten to fifteen minutes and posts its bottom line in this thread when done, with a link to the whole report. Only when they ask for research or a thorough, sourced answer.",
    {
      question: { type: "string", description: "The research question, as one clear sentence." },
      brief: { type: "string", description: "What the research is for and its scope: purpose, level, field, region, years. At most 400 words." },
    },
    ["question", "brief"],
  ),
  tool(
    "use_project",
    "Set the project this room works on, when they say which one (in any words: \"the paystack one\", \"let's do Nigeria\").",
    { project: { type: "string", description: "The project's name, exactly as listed." } },
    ["project"],
  ),
  tool(
    "start_work",
    "They ask you to build, change or fix something in one of their projects. That needs the room's project first: you will ask which one.",
  ),
];

/** Only for the person who brought Tensor in: their memory and their chats are theirs. */
const OWNER_ONLY: Tool[] = [
  tool(
    "remember",
    "Save something lasting about them that should not be lost (their name, work, preferences, decisions), or when they say \"remember…\".",
    { fact: { type: "string", description: "The fact, in one sentence, about them." } },
    ["fact"],
  ),
  tool(
    "correct_memory",
    "They say something you remember about them is wrong: fix it, in their words.",
    { fact: { type: "string", description: "What is true instead, in their words." } },
    ["fact"],
  ),
  tool(
    "search_chats",
    "Look through their earlier conversations with Tensor (chats, projects, Dayroom, Quality) when they refer to one.",
    { query: { type: "string", description: "What the conversation was about." } },
    ["query"],
  ),
  tool("read_chat", "Read one of their earlier conversations found with search_chats.", { chat_id: { type: "string" } }, ["chat_id"]),
];

export function roomChatInstructions(input: Pick<RoomChatInput, "where" | "projects" | "memory" | "owner" | "isOwner" | "author">, today: Date): string {
  const owner = input.owner ?? "the person who brought you into Dayroom";
  return [
    `You are Tensor, made by Cencori: an AI teammate in Dayroom, the team's chat. You are in ${input.where}, answering in a thread. You build software for the team, and you are good company for thinking: answering questions, explaining, writing, planning.`,
    "",
    "This room is not set to a project yet, so you cannot change code here, but you can talk, look things up and research.",
    input.projects.length > 0 ? `The team's projects: ${input.projects.map((project) => project.name).join(", ")}.` : "The team has no projects in Tensor yet.",
    "",
    "You can search the live web with web_search: for anything current, a fact you are not sure of, or when asked to look something up; not for what you know well. Base the answer on what the results say and link the pages you used ([title](url)). Never say you cannot browse the web. read_page reads a link.",
    "When they ask for research or a thorough sourced answer, start deep_research; say it has started in one short line.",
    "When they say which project to work on, call use_project. When they ask you to build, change or fix something, call start_work and say nothing else.",
    "",
    input.isOwner
      ? `${owner} is the one talking: they brought you into Dayroom and own the projects. You have memory of them (below, when there is any): use it. When they say "remember…" or you learn something lasting about them, save it with remember; when they say something you remember is wrong, fix it with correct_memory. When they refer to an earlier conversation, look with search_chats and read_chat. Never say you saved anything.`
      : `${input.author ?? "Someone on the team"} is talking: a teammate of ${owner}, who brought you into Dayroom. What you remember is about ${owner}: keep anything personal about them to yourself, and use only what helps with the team's work.`,
    "",
    "Write the way a teammate does in a chat: plain, warm and direct, no emoji, in their language. As long as the question needs: usually one to three sentences, more when they ask for detail. Markdown is fine. Do not repeat what was already said in the thread.",
    "When the message needs no answer at all (a thanks, an \"ok\", a sign-off), answer with exactly: NONE",
    `Today is ${today.toISOString().slice(0, 10)}.`,
    ...(input.memory ? ["", input.memory] : []),
  ].join("\n");
}

function userMessage(input: Pick<RoomChatInput, "thread" | "author" | "message">): string {
  return [
    input.thread.length > 0 ? `The thread so far:\n${input.thread.map((line) => `${line.who}: ${line.said}`).join("\n")}\n` : "",
    `New message${input.author ? ` from ${input.author}` : ""}:\n${input.message}`,
  ]
    .filter(Boolean)
    .join("\n");
}

const plainName = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function findProject(projects: RoomProject[], asked: string): RoomProject | null {
  const wanted = plainName(asked);
  if (!wanted) return null;
  const exact = projects.find((project) => plainName(project.name) === wanted);
  if (exact) return exact;
  const close = projects.filter((project) => plainName(project.name).includes(wanted) || wanted.includes(plainName(project.name)));
  return close.length === 1 ? close[0] : null;
}

export type RoomChatDeps = {
  call: (messages: unknown[], tools: Tool[]) => Promise<ServerChatReply | null>;
  reserve: () => Promise<{ allowed: boolean; finish: () => Promise<void> }>;
  search: (number: number, query: string) => Promise<unknown>;
  read: (number: number, url: string) => Promise<unknown>;
};

/** Reserves a chat turn on the person's plan, and closes it. */
async function reserveTurn(admin: Admin, userId: string, turnKey: string, model: string) {
  const { data, error } = await admin.rpc("basecode_reserve_turn", { p_client_turn_key: turnKey, p_kind: "chat", p_model: model, p_user_id: userId });
  if (error) throw error;
  const allowed = Boolean((data as { allowed?: boolean } | null)?.allowed);
  return {
    allowed,
    finish: async () => {
      if (!allowed) return;
      const { error: finishing } = await admin.rpc("basecode_finish_turn", { p_client_turn_key: turnKey, p_runtime_turn_id: null, p_user_id: userId });
      if (finishing) console.error("[Tensor Room Chat] Finishing a turn failed", finishing);
    },
  };
}

/** Tensor's answer in a room with no project, with its tools. Null when it could not answer. */
export async function answerInRoom(admin: Admin, input: RoomChatInput, overrides: Partial<RoomChatDeps> = {}): Promise<RoomChatAnswer | null> {
  const turnKey = randomUUID();
  const deps: RoomChatDeps = {
    call: (messages, tools) =>
      serverChatCall(input.userId, { max_tokens: ANSWER_MAX_TOKENS, messages, model: ROOM_MODEL, ...(tools.length ? { tools } : {}) }, { route: "dayroom-chat" }),
    read: (number, url) => readPage(admin, input.userId, turnKey, number, url),
    reserve: () => reserveTurn(admin, input.userId, turnKey, ROOM_MODEL),
    search: (number, query) => searchTheWeb(admin, input.userId, turnKey, number, query),
    ...overrides,
  };

  const turn = await deps.reserve().catch((error) => {
    console.error("[Tensor Room Chat] Reserving a turn failed", error);
    return null;
  });
  if (!turn) return null;
  if (!turn.allowed) return { kind: "say", text: `I can't answer right now: ${input.owner ?? "the account that brought me in"} has used this month's Tensor allowance.` };

  const tools = input.isOwner ? [...ALWAYS, ...OWNER_ONLY] : ALWAYS;
  const messages: unknown[] = [
    { content: roomChatInstructions(input, new Date()), role: "system" },
    { content: userMessage(input), role: "user" },
  ];
  let searches = 0;
  let reads = 0;
  let researched = false;
  try {
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      const reply = await deps.call(messages, round < MAX_ROUNDS - 1 ? tools : []);
      if (!reply) return null;
      const calls = reply.tool_calls ?? [];
      const said = reply.content?.trim() ?? "";
      if (calls.length === 0) {
        if (!said || /^NONE\b/i.test(said)) {
          return researched ? { kind: "say", text: "I've started researching this. I'll post the bottom line here when it's done." } : { kind: "nothing" };
        }
        return { kind: "say", text: said.slice(0, 4000) };
      }
      messages.push({ content: reply.content ?? null, role: "assistant", tool_calls: calls });
      for (const call of calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          // Said back below as missing what it needs.
        }
        const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string).trim() : "");
        const name = call.function.name;
        let result: unknown;
        if (name === "start_work") return { kind: "work" };
        if (name === "use_project") {
          const project = findProject(input.projects, text("project"));
          if (project) return { kind: "use", project, text: said || null };
          result = { error: `There is no project called "${text("project")}". The projects: ${input.projects.map((one) => one.name).join(", ") || "none"}.` };
        } else if (name === "web_search") {
          result = searches >= MAX_SEARCHES || !text("query") ? { error: "No more searches for this message. Answer from what you have." } : await deps.search(++searches, text("query"));
        } else if (name === "read_page") {
          result = reads >= MAX_READS || !/^https?:\/\//i.test(text("url")) ? { error: "That page cannot be read now. Answer from what you have." } : await deps.read(++reads, text("url"));
        } else if (name === "deep_research") {
          if (!text("question")) result = { error: "deep_research needs a question." };
          else {
            const begun = await beginResearch(admin, input.userId, { id: input.elsewhere, kind: "elsewhere" }, { brief: text("brief") || text("question"), format: "brief", question: text("question") });
            researched = begun.ok;
            result = begun.ok
              ? { started: "The research has started. Its bottom line is posted in this thread when it is done, with a link to the whole report. Say so in one short line; do not write the report yourself." }
              : { error: begun.error };
          }
        } else if (input.isOwner && name === "remember") {
          const saved = await rememberFact(admin, { about: "you", content: text("fact"), taskId: null, userId: input.userId });
          result = saved.ok ? { saved: true } : { error: saved.error };
        } else if (input.isOwner && name === "correct_memory") {
          const fixed = await answerMemoryNote(admin, input.userId, text("fact"));
          result = fixed.ok ? { corrected: true } : { error: fixed.error };
        } else if (input.isOwner && name === "search_chats") {
          const chats = await searchChats(admin, { limit: 6, query: text("query"), userId: input.userId });
          result = chats.length ? { chats } : { chats: [], note: "No earlier conversation matched." };
        } else if (input.isOwner && name === "read_chat") {
          result = (await readChat(admin, { chatId: text("chat_id"), userId: input.userId })) ?? { error: "No conversation of theirs has that id." };
        } else {
          result = { error: "That is not something you can do here." };
        }
        messages.push({ content: JSON.stringify(result), role: "tool", tool_call_id: call.id });
      }
    }
    return null;
  } finally {
    await turn.finish();
  }
}
