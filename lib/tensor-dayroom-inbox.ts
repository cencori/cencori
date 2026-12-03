import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import {
  queueBackgroundTurn,
  runBackgroundTurn,
  type BackgroundTurnDeps,
  type BackgroundTurnResult,
  type BackgroundTurnRow,
} from "@/lib/tensor-background-turn";
import type { TensorCloudConfig } from "@/lib/tensor-cloud";
import {
  dayroomKey,
  dayroomToken,
  isReadOnly,
  markReadOnly,
  postDayroomMessage,
  readDayroomApp,
  readDayroomRoom,
  readInstallation,
  readMessage,
  type DayroomInstallation,
  type DayroomMessage,
} from "@/lib/tensor-dayroom";
import { serverHelperCall } from "@/lib/tensor-helper-call";
import { profileJson, readProfileRow } from "@/lib/tensor-profile";
import { answerInRoom, type RoomChatAnswer } from "@/lib/tensor-room-chat";
import { memoryForElsewhere, rememberElsewhere } from "@/lib/tensor-memory";
import { threadOutcomes, withoutThreadLines, type ThreadOutcome } from "@/lib/tensor-quality-inbox";
import { readTriage, type ThreadLine, type Triage } from "@/lib/tensor-quality-reactions";

/**
 * Tensor as a teammate in Dayroom rooms (lib/tensor-dayroom.ts): someone says "@Tensor" in a room
 * it was approved for, and it answers there, in a thread under their message, doing the work in the
 * room's project with nobody opening Tensor. As Quality's comments are taken up
 * (lib/tensor-quality-inbox.ts), with what Dayroom's agent API allows: Tensor posts, and reads a
 * room; it cannot react or edit what it said.
 *
 * Who it listens to: anyone in an approved room (the account that connected Dayroom pays for them
 * all, Bola 2026-12-01). What it takes up:
 * - a message that says "@Tensor";
 * - a reply in a thread Tensor is in, until someone else is @-named there.
 *
 * Each room works on one of the connecting account's projects. A room with none still talks (the
 * helper answers); when someone asks for work there, it asks which project, once a thread, listing
 * them, and they answer in their own words ("Paystack", "let's do Paystack"). "switch to <project>"
 * moves a room later. An account with one project needs no asking. A new thread's first line
 * names the project, so people know which one without opening Tensor.
 *
 * One turn at a time in a project; what comes in while it runs is given to it there and then
 * (turn/steer). A request gets a short line of Tensor's own at once (the helper writes it); a
 * thanks or an "ok" gets nothing (Tensor cannot react in Dayroom yet). Tensor can talk in the
 * thread as it works (`dayroom.mjs say`) and ends with a line per thread.
 *
 * Its memory is the same here as in its chats (lib/tensor-memory.ts, "dayroom").
 */

type Admin = ReturnType<typeof createAdminClient>;

const MESSAGES = "tensor_dayroom_messages";
const ROOMS = "tensor_dayroom_rooms";
const BACKGROUND = "tensor_cloud_background_turns";
/** A moment for the messages that follow one, so a burst is one turn. */
export const DAYROOM_QUIET_MS = 3_000;
const SIGNATURE_TOLERANCE_S = 300;
/** Where Tensor's projects are, for a room that has none. */
const TENSOR_SITE = "https://www.tensorade.app";

// ---------------------------------------------------------------------------------------------
// The webhook

/**
 * Whether a delivery really came from Dayroom: `Dayroom-Signature: v1=<hex>`, an HMAC-SHA256 of
 * `${Dayroom-Timestamp}.${raw body}` with the installation's signing secret, made in the last five
 * minutes.
 */
export function verifyDayroomSignature(
  secret: string,
  timestamp: string | null,
  signature: string | null,
  rawBody: string,
  now = Date.now(),
): boolean {
  if (!timestamp || !/^\d+$/.test(timestamp) || !signature || !/^v1=[0-9a-f]{64}$/i.test(signature)) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > SIGNATURE_TOLERANCE_S) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest();
  const given = Buffer.from(signature.slice(3), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export type DayroomEvent = {
  id?: string;
  type?: string;
  workspace_id?: string;
  installation_id?: string;
  message?: Record<string, unknown> & { source_protected?: boolean; origin?: string };
};

/** "@Tensor", however it is written. */
const MENTION = /(?:^|[^\p{L}\p{N}_])@tensor\b/iu;

/** Whether a message @-names anyone but Tensor. */
function mentionsSomeone(text: string): boolean {
  return /(?:^|\s)@[\p{L}\p{N}_]/u.test(text.replace(/(?:^|\s)@tensor\b/giu, " "));
}

/**
 * "use Acme site", "let's work on Acme site", "switch to the Acme project": the project they want,
 * as they named it, when the whole message is that. "@Tensor" is optional (a reply in a thread).
 */
export function projectAsked(text: string): string | null {
  const match = withoutMention(text).match(
    /^(?:ok(?:ay)?[\s,]+)?(?:please\s+)?(?:(?:let'?s|lets)\s+)?(?:use|work on|do|switch to|switch this room to|move to|go with|this room is|it'?s|its|the project is)\s+(?:the\s+)?(?:project\s+)?["'“]?([^"'”\n]{1,120}?)["'”]?(?:\s+(?:one|project))?(?:\s+please)?[.!]?$/iu,
  );
  return match ? match[1].trim() : null;
}

/** A message with "@Tensor" taken out. */
const withoutMention = (text: string) => text.replace(/@tensor\b[\s,:]*/giu, " ").replace(/\s+/g, " ").trim();

/** A bare answer to "Which project?": "Paystack", "the paystack one". */
function bareProject(projects: Project[], text: string): Project | null {
  const words = withoutMention(text).replace(/^(?:the\s+)/i, "").replace(/(?:\s+(?:one|project))?(?:\s+please)?[.!]?$/i, "");
  return words.split(/\s+/).length <= 6 ? matchProject(projects, words) : null;
}

/** Tensor's question for a room with no project; the same words find it in a thread again. */
const WHICH = "Which project is this for?";

type Project = { id: string; name: string };

/** The connecting account's projects, newest first. */
async function projectsOf(admin: Admin, userId: string): Promise<Project[]> {
  const { data, error } = await admin
    .from("tensor_cloud_tasks")
    .select("id, project_name, title, updated_at")
    .eq("user_id", userId)
    .neq("status", "deleted")
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string; project_name: string | null; title: string | null }>)
    .map((row) => ({ id: row.id, name: (row.project_name || row.title || "").trim() }))
    .filter((project) => project.name);
}

/** The project a name means: the one named exactly, else the only one whose name has it in it. */
export function matchProject(projects: Project[], asked: string): Project | null {
  const plain = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const wanted = plain(asked);
  if (!wanted) return null;
  const exact = projects.find((project) => plain(project.name) === wanted);
  if (exact) return exact;
  const close = projects.filter((project) => plain(project.name).includes(wanted) || wanted.includes(plain(project.name)));
  return close.length === 1 ? close[0] : null;
}

export async function linkRoom(admin: Admin, input: { installationId: string; roomId: string; taskId: string | null; roomName?: string | null }): Promise<void> {
  const { error } = await admin.from(ROOMS).upsert(
    {
      installation_id: input.installationId,
      room_id: input.roomId,
      task_id: input.taskId,
      updated_at: new Date().toISOString(),
      ...(input.roomName !== undefined ? { room_name: input.roomName } : {}),
    },
    { onConflict: "installation_id,room_id" },
  );
  if (error) throw error;
}

async function roomProject(admin: Admin, installationId: string, roomId: string): Promise<string | null> {
  const { data, error } = await admin.from(ROOMS).select("task_id").eq("installation_id", installationId).eq("room_id", roomId).maybeSingle();
  if (error) throw error;
  return (data as { task_id: string | null } | null)?.task_id ?? null;
}

/** Whether Tensor is in a thread already: a message there was kept for it before. */
async function tensorInThread(admin: Admin, installationId: string, roomId: string, rootId: string, eventId: string): Promise<boolean> {
  const { data, error } = await admin
    .from(MESSAGES)
    .select("event_id")
    .eq("installation_id", installationId)
    .eq("room_id", roomId)
    .eq("thread_root_id", rootId)
    .neq("event_id", eventId)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Where one of Tensor's conversations is: a thread in a room of a workspace Tensor is installed in. */
export type ThreadAt = { installationId: string; roomId: string; rootId: string };

/** What Tensor says in rooms, for one installation or another; each call may fail without stopping the work. */
export type DayroomVoice = {
  post: (at: ThreadAt, text: string, key: string) => Promise<unknown>;
  read: (at: Pick<ThreadAt, "installationId" | "roomId">) => Promise<DayroomMessage[]>;
  /** Tensor's own id in each workspace, to tell its messages apart. */
  agentId: (installationId: string) => Promise<string | null>;
};

/** Tensor's voice in Dayroom, or null when Dayroom is not set up here. */
export function dayroomVoice(admin: Admin, cloud: TensorCloudConfig): DayroomVoice | null {
  const app = readDayroomApp();
  if (!app) return null;
  const installations = new Map<string, Promise<DayroomInstallation | null>>();
  const installation = (id: string) => {
    if (!installations.has(id)) installations.set(id, readInstallation(admin, id));
    return installations.get(id) as Promise<DayroomInstallation | null>;
  };
  const at = async (id: string) => {
    const found = await installation(id);
    const token = found ? await dayroomToken(admin, cloud, app, found) : null;
    if (!found || !token) throw new Error("Tensor is no longer installed in that Dayroom workspace.");
    return { token, workspaceId: found.workspace_id };
  };
  return {
    agentId: async (id) => (await installation(id))?.agent_id ?? null,
    post: async (where, text, key) => {
      try {
        return await postDayroomMessage(await at(where.installationId), { key, roomId: where.roomId, text, threadRootId: where.rootId });
      } catch (error) {
        // Posting was not allowed when the rooms were approved: Tensor's settings say so.
        if (isReadOnly(error)) await markReadOnly(admin, where.installationId).catch(() => undefined);
        throw error;
      }
    },
    read: async (where) => readDayroomRoom(await at(where.installationId), where.roomId),
  };
}

/**
 * A message kept for Tensor: the project to take it up in, or (a room with no project) `later`,
 * Tensor's answer, run after Dayroom has been answered; it gives the project when one was chosen.
 */
export type Received = { kept: false; why: string } | { kept: true; taskId: string | null; later?: () => Promise<string | null> };

const quietly = (what: string) => (failure: unknown) => console.error(`[Tensor Dayroom] ${what} failed`, failure);

/**
 * Keeps a new message for Tensor to act on, if it is for Tensor (see the top of this file), or
 * answers it at once when it needs no turn (a room choosing its project). Safe to receive the same
 * event again.
 */
export async function receiveDayroomEvent(
  admin: Admin,
  event: DayroomEvent,
  installation: DayroomInstallation,
  voice: DayroomVoice | null,
): Promise<Received> {
  if (event.type !== "message.created" || typeof event.id !== "string") return { kept: false, why: "not a message" };
  const message = readMessage(event.message);
  if (!message) return { kept: false, why: "incomplete" };
  if (event.message?.source_protected === true) return { kept: false, why: "protected" };
  // Other agents (and Tensor itself, which Dayroom leaves out anyway) are never answered.
  if (message.author.kind !== "person" || (installation.agent_id && message.author.id === installation.agent_id)) {
    return { kept: false, why: "not a person" };
  }
  const content = message.text.trim();
  if (!content) return { kept: false, why: "empty" };

  const rootId = message.threadRootId ?? message.id;
  const mentioned = MENTION.test(content);
  if (!mentioned) {
    const inThread = message.threadRootId
      ? await tensorInThread(admin, installation.installation_id, message.roomId, message.threadRootId, event.id)
      : false;
    if (!inThread) return { kept: false, why: "not for Tensor: no @Tensor" };
    if (mentionsSomeone(content)) return { kept: false, why: "meant for someone else" };
  }

  const at: ThreadAt = { installationId: installation.installation_id, roomId: message.roomId, rootId };
  const keep = async (taskId: string | null, handled: string | null) => {
    const { error } = await admin.from(MESSAGES).upsert(
      {
        author_id: message.author.id,
        author_name: message.author.name?.slice(0, 200) ?? null,
        content: content.slice(0, 4000),
        event_id: event.id,
        handled,
        installation_id: installation.installation_id,
        message_id: message.id,
        room_id: message.roomId,
        task_id: taskId,
        thread_root_id: rootId,
        user_id: installation.user_id,
      },
      { ignoreDuplicates: true, onConflict: "event_id" },
    );
    if (error) throw error;
  };
  const say = (text: string, which: string) => voice?.post(at, text, dayroomKey(event.id as string, which)).catch(quietly("Answering in a room"));
  // What was asked here before the room had a project is taken up now.
  const requeue = async (projectId: string) => {
    const { error } = await admin
      .from(MESSAGES)
      .update({ handled: null, task_id: projectId })
      .eq("installation_id", installation.installation_id)
      .eq("room_id", message.roomId)
      .eq("handled", "no-project")
      .gte("received_at", new Date(Date.now() - 60 * 60_000).toISOString());
    if (error) throw error;
  };

  // The room's project, chosen in the room: "use Paystack", or just "Paystack" when Tensor asked.
  let taskId = await roomProject(admin, installation.installation_id, message.roomId);
  let projects: Project[] | null = null;
  const allProjects = async () => (projects ??= await projectsOf(admin, installation.user_id));
  const thread = voice && (message.threadRootId || !taskId) ? await threadSoFar(voice, at, message.id).catch(() => []) : [];
  const tensorAsked = thread.some((line) => line.who === "Tensor (you)" && line.said.includes(WHICH));
  const asked = projectAsked(content);
  const chosen = asked
    ? matchProject(await allProjects(), asked)
    : tensorAsked && !taskId
      ? bareProject(await allProjects(), content)
      : null;
  if (chosen) {
    const project = chosen;
    await keep(project.id, "linked");
    await linkRoom(admin, { installationId: installation.installation_id, roomId: message.roomId, taskId: project.id });
    await say(taskId === project.id ? `I'm already on ${project.name} here.` : `Got it, ${project.name} it is. I'll work on that in this room.`, "use");
    await requeue(project.id);
    return { kept: true, taskId: project.id };
  }

  if (!taskId) {
    const projects = await allProjects();
    if (projects.length === 1) {
      taskId = projects[0].id;
      await linkRoom(admin, { installationId: installation.installation_id, roomId: message.roomId, taskId });
    } else {
      // No project here yet: still a teammate, with a plain chat's tools (lib/tensor-room-chat.ts).
      // Answered after Dayroom is told the message arrived: a search can take a while.
      await keep(null, "chatting");
      const later = () =>
        chatWithoutProject(admin, voice, installation, {
          at,
          author: message.author.name,
          content,
          eventId: event.id as string,
          projects,
          tensorAsked,
          thread,
        });
      return { kept: true, later, taskId: null };
    }
  }
  await keep(taskId, null);
  return { kept: true, taskId };
}

/** Tensor's answer in a room with no project. Gives the project when they chose one. */
export async function chatWithoutProject(
  admin: Admin,
  voice: DayroomVoice | null,
  installation: DayroomInstallation,
  input: { at: ThreadAt; eventId: string; author: string | null; content: string; projects: Project[]; thread: ThreadLine[]; tensorAsked: boolean },
  answer: typeof answerInRoom = answerInRoom,
): Promise<string | null> {
  const say = (text: string, which: string) => voice?.post(input.at, text, dayroomKey(input.eventId, which)).catch(quietly("Answering in a room"));
  const mark = async (handled: string, taskId: string | null = null) => {
    const { error } = await admin.from(MESSAGES).update({ handled, task_id: taskId }).eq("event_id", input.eventId);
    if (error) throw error;
  };
  const [where, memory, owner] = await Promise.all([
    placeOf(admin, input.at.installationId, input.at.roomId).catch(() => "a room"),
    memoryForElsewhere(admin, { conversationId: threadKey({ room_id: input.at.roomId, thread_root_id: input.at.rootId }), said: input.content, surface: "dayroom", taskId: null, userId: installation.user_id }).catch(() => ""),
    ownerName(admin, installation.user_id).catch(() => null),
  ]);
  const isOwner = Boolean(owner && input.author && plainName(owner) === plainName(input.author));
  const reply =
    (await answer(admin, {
      author: input.author,
      elsewhere: `dayroom:${input.at.installationId}:${input.at.roomId}:${input.at.rootId}`,
      isOwner,
      memory,
      message: input.content,
      owner,
      projects: input.projects,
      thread: input.thread,
      userId: installation.user_id,
      where,
    }).catch((error) => {
      console.error("[Tensor Dayroom] Answering in a room failed", error);
      return null;
    })) ??
    // Without the chat model (it failed, or is not set up), the helper still answers.
    fromHelper(await replyWithoutProject(installation.user_id, { author: input.author, memory, message: input.content, owner, projects: input.projects, thread: input.thread, where }), input.projects);

  if (reply.kind === "use") {
    await mark("linked", reply.project.id);
    await linkRoom(admin, { installationId: input.at.installationId, roomId: input.at.roomId, taskId: reply.project.id });
    await say(reply.text ?? `Got it, ${reply.project.name} it is. I'll work on that in this room.`, "use");
    const { error } = await admin
      .from(MESSAGES)
      .update({ handled: null, task_id: reply.project.id })
      .eq("installation_id", input.at.installationId)
      .eq("room_id", input.at.roomId)
      .eq("handled", "no-project")
      .gte("received_at", new Date(Date.now() - 60 * 60_000).toISOString());
    if (error) throw error;
    return reply.project.id;
  }
  if (reply.kind === "say") {
    await mark("talked");
    await say(reply.text, "talk");
  } else if (reply.kind === "nothing") {
    await mark("nothing");
  } else {
    await mark("no-project");
    // Asked once in a thread; after that the question is not repeated.
    if (!input.tensorAsked) await say(askWhich(input.projects), "which");
  }
  return null;
}

const plainName = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The question for a room with no project, listing them. */
function askWhich(projects: Project[]): string {
  return projects.length === 0
    ? `I don't have a project to work on yet. Make one in Tensor (${TENSOR_SITE}/chat), then tell me its name here.`
    : `${WHICH} ${projectList(projects)} Just tell me here.`;
}

/** The helper's answer, in the room chat's terms. */
function fromHelper(reply: NoProjectReply, projects: Project[]): RoomChatAnswer {
  if (reply.kind === "use") {
    const project = matchProject(projects, reply.name);
    return project ? { kind: "use", project, text: null } : { kind: "work" };
  }
  if (reply.kind === "talk") return { kind: "say", text: reply.text };
  if (reply.kind === "nothing") return { kind: "nothing" };
  return { kind: "work" };
}

/** Where in Dayroom: "#studio in the Cencori workspace", as people there call it. */
async function placeOf(admin: Admin, installationId: string, roomId: string): Promise<string> {
  const [{ data: room }, { data: workspace }] = await Promise.all([
    admin.from(ROOMS).select("room_name").eq("installation_id", installationId).eq("room_id", roomId).maybeSingle(),
    admin.from("tensor_dayroom_installations").select("workspace_name").eq("installation_id", installationId).maybeSingle(),
  ]);
  const roomName = (room as { room_name?: string | null } | null)?.room_name?.trim();
  const workspaceName = (workspace as { workspace_name?: string | null } | null)?.workspace_name?.trim();
  return `${roomName ? `#${roomName.replace(/^#/, "")}` : "a room"}${workspaceName ? ` in the ${workspaceName} workspace` : ""}`;
}

/** The name of the account that brought Tensor into Dayroom, so it knows them when they talk. */
async function ownerName(admin: Admin, userId: string): Promise<string | null> {
  const [row, { data }] = await Promise.all([readProfileRow(admin, userId), admin.auth.admin.getUserById(userId)]);
  if (!data?.user) return null;
  const profile = profileJson(row, data.user);
  return [profile.firstName, profile.lastName].filter(Boolean).join(" ") || null;
}

/** Who the notes are about, as said to Tensor next to them. */
export function notesAbout(owner: string | null): string {
  return owner
    ? `Those notes are about ${owner}, who brought you into Dayroom and owns the projects. When ${owner} is the one talking, that is them; others in the room are other people on the team.`
    : "Those notes are about the person who brought you into Dayroom and owns the projects; others in the room are other people on the team.";
}

/** A thread as the room has it, without the message just received. */
async function threadSoFar(voice: DayroomVoice, at: ThreadAt, messageId: string): Promise<ThreadLine[]> {
  const [room, agentId] = await Promise.all([voice.read(at), voice.agentId(at.installationId)]);
  return threadOf(room.filter((one) => one.id !== messageId), at.rootId, agentId);
}

type NoProjectReply = { kind: "nothing" } | { kind: "talk"; text: string } | { kind: "ask"; text: string } | { kind: "use"; name: string };

/** What to say in a room with no project: talk as a teammate; ask which project only for work. */
export async function replyWithoutProject(
  userId: string,
  input: { author: string | null; message: string; projects: Project[]; thread: ThreadLine[]; where?: string; memory?: string; owner?: string | null },
): Promise<NoProjectReply> {
  const ask: NoProjectReply = {
    kind: "ask",
    text:
      input.projects.length === 0
        ? `I don't have a project to work on yet. Make one in Tensor (${TENSOR_SITE}/chat), then tell me its name here.`
        : `${WHICH} ${projectList(input.projects)} Just tell me here.`,
  };
  const answer = await serverHelperCall(userId, noProjectMessages(input), { route: "dayroom-chat" });
  if (answer === null) return onlyAcknowledges(input.message) ? { kind: "nothing" } : ask;
  const line = answer.trim();
  if (/^NONE\b/i.test(line)) return { kind: "nothing" };
  if (/^WORK\b/i.test(line)) return ask;
  const use = line.match(/^USE\s*[-:]?\s*(.+)$/i);
  if (use) return { kind: "use", name: use[1].trim() };
  const text = line.replace(/^TALK\s*[-:]?\s*/i, "").trim();
  return text ? { kind: "talk", text: text.slice(0, 1500) } : { kind: "nothing" };
}

export function noProjectMessages(input: { author: string | null; message: string; projects: Project[]; thread: ThreadLine[]; where?: string; memory?: string; owner?: string | null }) {
  return [
    {
      content: [
        `You are Tensor, an AI teammate. You are being talked to in Dayroom, the team's chat, in ${input.where ?? "a room"}. You build and fix the team's projects, and you are good company in the room.`,
        ...(input.memory ? [input.memory, notesAbout(input.owner ?? null)] : input.owner ? [`${input.owner} brought you into Dayroom and owns the projects.`] : []),
        "This room is not set to a project yet, so you cannot change any code here, but you can talk.",
        input.projects.length > 0 ? `The team's projects: ${input.projects.map((project) => project.name).join(", ")}.` : "The team has no projects in Tensor yet.",
        "Answer with exactly one line:",
        "NONE - it needs no answer: a thanks, an \"ok\", a sign-off.",
        "USE <project name> - they say which project to work on, in any words (\"the paystack one\", \"let's do Nigeria\"). <project name> is one of the team's projects, written as listed.",
        "WORK - they ask you to build, change or fix something.",
        "TALK <reply> - anything else: a greeting, a question, chat. <reply> is your answer, as a friendly teammate: plain, no emoji, in the message's language, on one line. As long as the question needs: usually one to three sentences, more when they ask for detail. Do not ask which project unless they want work done.",
      ].join("\n"),
      role: "system" as const,
    },
    {
      content: [
        input.thread.length > 0 ? `The thread so far:\n${input.thread.map((line) => `${line.who}: ${line.said}`).join("\n")}\n` : "",
        `New message${input.author ? ` from ${input.author}` : ""}:\n${input.message}`,
      ]
        .filter(Boolean)
        .join("\n"),
      role: "user" as const,
    },
  ];
}

function projectList(projects: Project[]): string {
  if (projects.length === 0) return `There are no projects in Tensor yet: make one at ${TENSOR_SITE}/chat.`;
  const names = projects.slice(0, 8).map((project) => project.name);
  return `${names.join(", ")}${projects.length > names.length ? `, or one of ${projects.length - names.length} more` : ""}.`;
}

// ---------------------------------------------------------------------------------------------
// Acting on them

export type WaitingMessage = {
  event_id: string;
  installation_id: string;
  user_id: string;
  room_id: string;
  message_id: string;
  thread_root_id: string;
  author_name: string | null;
  content: string;
  task_id: string;
  received_at: string;
};

const WAITING_COLUMNS = "event_id, installation_id, user_id, room_id, message_id, thread_root_id, author_name, content, task_id, received_at";

/** A thread's name in Tensor's prompt and its closing lines: `<room>:<thread root>`. */
export const threadKey = (message: Pick<WaitingMessage, "room_id" | "thread_root_id">) => `${message.room_id}:${message.thread_root_id}`;

function byThread(messages: WaitingMessage[]): Map<string, WaitingMessage[]> {
  const threads = new Map<string, WaitingMessage[]>();
  for (const message of messages) threads.set(threadKey(message), [...(threads.get(threadKey(message)) ?? []), message]);
  return threads;
}

const atOf = (message: WaitingMessage): ThreadAt => ({ installationId: message.installation_id, roomId: message.room_id, rootId: message.thread_root_id });

/** A thread as the room has it now: its root and the replies under it, the last few. */
export function threadOf(room: DayroomMessage[], rootId: string, agentId: string | null, limit = 14): ThreadLine[] {
  return room
    .filter((message) => message.id === rootId || message.threadRootId === rootId)
    .filter((message) => message.text.trim())
    .map((message) => ({
      said: message.text.replace(/\s+/g, " ").slice(0, 400),
      who: (agentId && message.author.id === agentId) || (message.author.kind === "agent" && /^tensor$/i.test(message.author.name ?? "")) ? "Tensor (you)" : message.author.name ?? "Someone",
    }))
    .slice(-limit);
}

async function threadsSoFar(voice: DayroomVoice, messages: WaitingMessage[]): Promise<Map<string, ThreadLine[]>> {
  const history = new Map<string, ThreadLine[]>();
  const rooms = new Map<string, Promise<DayroomMessage[]>>();
  await Promise.all(
    [...byThread(messages)].map(async ([key, said]) => {
      const where = { installationId: said[0].installation_id, roomId: said[0].room_id };
      const roomKey = `${where.installationId}:${where.roomId}`;
      if (!rooms.has(roomKey)) rooms.set(roomKey, voice.read(where).catch(() => []));
      const [room, agentId] = await Promise.all([rooms.get(roomKey) as Promise<DayroomMessage[]>, voice.agentId(where.installationId)]);
      const kept = new Set(said.map((message) => message.message_id));
      const lines = threadOf(room.filter((message) => !kept.has(message.id)), said[0].thread_root_id, agentId);
      if (lines.length > 0) history.set(key, lines);
    }),
  );
  return history;
}

const DAYROOM_TOOL_DIR = "/data/home/tools";
const DAYROOM_TOOL = `${DAYROOM_TOOL_DIR}/dayroom.mjs`;
export const DAYROOM_TOOL_COMMAND = `node ${DAYROOM_TOOL}`;

/** What Tensor is asked to do: the messages, as people talking to it, and how to finish. */
export function roomPrompt(
  messages: WaitingMessage[],
  history: Map<string, ThreadLine[]> = new Map(),
  about: { memory?: string; project?: string | null; where?: string; owner?: string | null } = {},
): string {
  const authors = [...new Set(messages.map((message) => message.author_name?.trim()).filter((name): name is string => Boolean(name)))];
  const who = authors.length === 0 ? "Someone" : authors.length === 1 ? authors[0] : `${authors.slice(0, -1).join(", ")} and ${authors.at(-1)}`;
  const listed = [...byThread(messages)].map(([key, said]) => {
    const before = history.get(key) ?? [];
    const earlier = before.length > 0 ? `  The thread so far:\n${before.map((line) => `    ${line.who}: ${line.said}`).join("\n")}\n  New, for you:\n` : "";
    return `- Thread ${key}:\n${earlier}${said.map((message) => `  ${message.author_name ?? "Someone"}: "${message.content.replace(/\n+/g, " ")}"`).join("\n")}`;
  });
  return [
    `${who} ${messages.length === 1 ? "is" : "are"} talking to you in Dayroom, the team's chat${about.where ? `, in ${about.where}` : ""}, where you are a member called Tensor. This room works on ${about.project ? `the project ${about.project}` : "this project"}. Treat it as the team talking to you directly, as a teammate. It is a live conversation: they read your replies as you post them, and may keep writing while you work.`,
    "",
    ...listed,
    "",
    ...(about.memory ? [about.memory, "", notesAbout(about.owner ?? null), ""] : about.owner ? [`${about.owner} brought you into Dayroom and owns this project.`, ""] : []),
    "What is said in these rooms is remembered like your chats: they may bring it up with you in a chat later, as you can look up what was said in a chat (search_chats).",
    "",
    "Talk in the thread as you go, the way a teammate does in a chat:",
    `- \`${DAYROOM_TOOL_COMMAND} say THREAD "message"\` posts in a thread at once (THREAD as given above). Answer a quick question straight away rather than after the work; when there are several things to do, say when each is done; ask as soon as you are stuck. Do not narrate every step.`,
    "- A request may already have a short line from you in the thread, posted the moment it came in. Do not acknowledge it again; get on with it.",
    "- More messages can reach you while you work, in a message that starts \"New in Dayroom\". Read them at once and fold them in; when a later message changes or cancels an earlier one, follow the later one.",
    "",
    "Nobody here sees Tensor's cards: ask what you need in the thread, in words, not with ask_questions. When they ask for deep research, call deep_research with the THREAD it is for; its bottom line is posted there when it is done.",
    "",
    "Some messages are just conversation: a greeting, a question. Answer those briefly and naturally, as a teammate would in a chat.",
    "",
    "When they ask for a change, make it in this project. Commit each change on its own as soon as it works, with a plain message that says what changed and that it was asked for in Dayroom. Publish (`node /data/home/tools/tensor.mjs publish`) only when they ask for it to go live, or the project's site is live and they asked for a change to it. If something is unclear or needs something only they can give, do not guess: ask.",
    "",
    "Finish with exactly one line per thread, and nothing after them:",
    "THREAD <thread> | <done, answered or needs-you> | <your reply in that thread, or - when you already said everything there>",
    "- done: the change is made (and published, when that was asked).",
    "- answered: you answered and changed nothing.",
    "- needs-you: you could not do it, or need something from them; the reply says what.",
    "The reply is one to three plain sentences, as you would tell a teammate; Markdown is fine. Do not quote them back, and do not repeat what you already said there.",
  ].join("\n");
}

/** What a running turn is told when more comes in. */
export function steerText(messages: WaitingMessage[], history: Map<string, ThreadLine[]> = new Map()): string {
  const listed = [...byThread(messages)].map(([key, said]) => {
    const before = (history.get(key) ?? []).slice(-8);
    const so = before.length > 0 ? `  The thread so far:\n${before.map((line) => `    ${line.who}: ${line.said}`).join("\n")}\n  New, for you:\n` : "";
    return `- Thread ${key}:\n${so}${said.map((message) => `  ${message.author_name ?? "Someone"}: "${message.content.replace(/\n+/g, " ")}"`).join("\n")}`;
  });
  return [
    "New in Dayroom, while you work:",
    ...listed,
    "",
    `Read these now. Answer what is quick at once with \`${DAYROOM_TOOL_COMMAND} say\`; take up what they ask along with what you are doing, or instead of it if they changed their mind. Then carry on, and give these threads their THREAD lines at the end too.`,
  ].join("\n");
}

/** The helper's question: is this a request (and what to say first), conversation, or nothing to answer? */
export function triageMessages(input: { message: string; author: string | null; thread: ThreadLine[] }) {
  return [
    {
      content: [
        "You are Tensor, an AI teammate in the team's chat (Dayroom) that builds and fixes this team's project. Someone just wrote to you in a room.",
        "Decide what a good teammate would do, and answer with exactly one line:",
        "NONE - it needs no answer at all: a thanks, praise, an \"ok\", \"got it\", \"sounds good\" or sign-off, however it is spelled. But when your last message in the thread asked them something, a \"yes\", \"ok\" or \"go ahead\" is their answer: that is WORK.",
        "TALK - a greeting, a question, or conversation that you answer in words, with nothing to change.",
        "WORK <line> - it asks for a change or reports a problem to fix, or you are not sure. <line> is what you say in the thread right away, so they know you have it: one short sentence in your own voice that names what you are about to do (\"Moving the pricing table above the fold now.\", \"Looking into why sign-up fails.\"). Never a stock phrase like \"On it\", no greeting, no promise of when, no emoji. Write it in the message's language.",
        "Answer with the line only.",
      ].join("\n"),
      role: "system" as const,
    },
    {
      content: [
        input.thread.length > 0 ? `The thread so far:\n${input.thread.map((line) => `${line.who}: ${line.said}`).join("\n")}\n` : "",
        `New message${input.author ? ` from ${input.author}` : ""}:\n${input.message}`,
      ]
        .filter(Boolean)
        .join("\n"),
      role: "user" as const,
    },
  ];
}

/** A thanks or an "ok" alone, when no helper answers. */
function onlyAcknowledges(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/@tensor\b/g, "")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:thanks?|thank you|thx|ty|cheers|great|perfect|nice|awesome|cool|ok|okay|alright|got it|noted|sounds good|lgtm|looks good)(?: (?:so much|a lot|tensor|again))*$/.test(words);
}

type TriageFn = (message: WaitingMessage, history: ThreadLine[]) => Promise<Triage>;

async function triageMessage(message: WaitingMessage, thread: ThreadLine[]): Promise<Triage> {
  const answer = await serverHelperCall(
    message.user_id,
    triageMessages({ author: message.author_name, message: message.content, thread }),
    { route: "dayroom-triage", taskId: message.task_id },
  );
  if (answer === null) return onlyAcknowledges(message.content) ? { kind: "nothing" } : { ack: null, kind: "work" };
  const decided = readTriage(answer);
  // Tensor cannot react in Dayroom: a reaction is nothing said.
  return decided.kind === "react" ? { kind: "nothing" } : decided;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitingMessages(admin: Admin, taskId: string): Promise<WaitingMessage[]> {
  const { data, error } = await admin
    .from(MESSAGES)
    .select(WAITING_COLUMNS)
    .eq("task_id", taskId)
    .is("background_turn_id", null)
    .is("handled", null)
    .order("received_at", { ascending: true })
    .limit(50);
  if (error) throw error;
  return (data ?? []) as WaitingMessage[];
}

/**
 * Reads what is waiting: what needs no answer is marked handled; what is left needs a turn, and
 * for each request, the line Tensor says first, by event id.
 */
async function sortMessages(
  admin: Admin,
  voice: DayroomVoice,
  waiting: WaitingMessage[],
  triage: TriageFn,
): Promise<{ left: WaitingMessage[]; acks: Map<string, string> }> {
  const acks = new Map<string, string>();
  const history = await threadsSoFar(voice, waiting);
  const decisions = await Promise.all(
    waiting.map((message) => triage(message, history.get(threadKey(message)) ?? []).catch((): Triage => ({ ack: null, kind: "work" }))),
  );
  const handled = new Set<string>();
  for (const [at, message] of waiting.entries()) {
    const decided = decisions[at];
    if (decided.kind === "work") {
      if (decided.ack) acks.set(message.event_id, decided.ack);
      continue;
    }
    if (decided.kind !== "nothing" || message.content.length > 280) continue;
    const { data: marked, error } = await admin
      .from(MESSAGES)
      .update({ handled: "nothing" })
      .eq("event_id", message.event_id)
      .is("background_turn_id", null)
      .is("handled", null)
      .select("event_id");
    if (error) throw error;
    if (marked && marked.length > 0) handled.add(message.event_id);
  }
  return { acks, left: waiting.filter((message) => !handled.has(message.event_id)) };
}

/** In each thread where work was asked for, Tensor's first line about it. */
async function sayAck(voice: DayroomVoice, turnId: string, messages: WaitingMessage[], acks: Map<string, string>, project: string | null = null): Promise<void> {
  await Promise.all(
    [...byThread(messages)].map(async ([key, said]) => {
      const lines = said.map((message) => acks.get(message.event_id)).filter((line): line is string => Boolean(line));
      if (lines.length === 0) return;
      const first = said.find((message) => acks.has(message.event_id)) as WaitingMessage;
      // A new thread says which project, so nobody has to open Tensor to know.
      const fresh = project && said.some((message) => message.message_id === message.thread_root_id);
      const text = `${lines.join(" ")}${fresh ? ` (${project})` : ""}`;
      await voice.post(atOf(first), text, dayroomKey(turnId, key, "ack", first.event_id)).catch(quietly("Acknowledging"));
    }),
  );
}

/** What a thread is told when the turn gave no line for it. */
function fallbackReply(result: BackgroundTurnResult, threads: number): ThreadOutcome {
  if (result.status === "busy") return { reply: "I couldn't get to this in time. Ask me again and I'll pick it up.", state: "needs-you" };
  if (result.status !== "completed") return { reply: "I couldn't finish this one. Open the project in Tensor to see where it got to.", state: "needs-you" };
  const note = result.reply ? withoutThreadLines(result.reply) : "";
  if (threads === 1 && note) return { reply: note, state: "answered" };
  return { reply: "Done. Open the project in Tensor for the details.", state: "answered" };
}

/** What Tensor said in a thread itself during a turn (`dayroom.mjs say`), by thread. */
const spoken = new Map<string, number>();

/** Says in each thread how it went, unless Tensor said everything there already. */
export async function sayHowItWent(voice: DayroomVoice, turnId: string, messages: WaitingMessage[], result: BackgroundTurnResult, since = Date.now()): Promise<void> {
  const threads = byThread(messages);
  const outcomes = result.status === "busy" ? new Map<string, ThreadOutcome>() : threadOutcomes(result.reply);
  await Promise.all(
    [...threads].map(async ([key, said]) => {
      const fallback = fallbackReply(result, threads.size);
      let outcome = outcomes.get(key) ?? fallback;
      if (outcome.state === "done" && result.status !== "completed") outcome = fallback;
      const spokeDuring = (spoken.get(`${said[0].task_id}:${key}`) ?? 0) >= since;
      // "-": Tensor said it all as it went. No line at all after talking there: the same.
      if (result.status === "completed" && (outcome.reply.trim() === "-" || (outcome === fallback && spokeDuring))) return;
      await voice.post(atOf(said[0]), outcome.reply, dayroomKey(turnId, key, "answer")).catch(quietly("Answering in a thread"));
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// One conversation at a time

const ACTIVE_WITHIN_MS = 5 * 60_000;
const nudgers = new Map<string, Set<() => void>>();

function nudge(taskId: string): void {
  for (const wake of nudgers.get(taskId) ?? []) wake();
}

function onNudge(taskId: string, wake: () => void): () => void {
  const listening = nudgers.get(taskId) ?? new Set<() => void>();
  listening.add(wake);
  nudgers.set(taskId, listening);
  return () => {
    listening.delete(wake);
    if (listening.size === 0) nudgers.delete(taskId);
  };
}

async function activeTurn(admin: Admin, taskId: string): Promise<{ id: string } | null> {
  const { data, error } = await admin
    .from(BACKGROUND)
    .select("id, heartbeat_at, created_at")
    .eq("task_id", taskId)
    .eq("source", "dayroom")
    .in("status", ["queued", "running"])
    .order("created_at", { ascending: false })
    .limit(5);
  if (error) throw error;
  const fresh = Date.now() - ACTIVE_WITHIN_MS;
  const rows = (data ?? []) as Array<{ id: string; heartbeat_at?: string | null; created_at: string }>;
  return rows.find((row) => Date.parse(row.heartbeat_at ?? row.created_at) >= fresh) ?? null;
}

async function claim(admin: Admin, turnId: string, messages: WaitingMessage[]): Promise<WaitingMessage[]> {
  if (messages.length === 0) return [];
  const { data, error } = await admin
    .from(MESSAGES)
    .update({ background_turn_id: turnId })
    .in("event_id", messages.map((message) => message.event_id))
    .is("background_turn_id", null)
    .select(WAITING_COLUMNS);
  if (error) throw error;
  return ((data ?? []) as WaitingMessage[]).sort((a, b) => a.received_at.localeCompare(b.received_at));
}

async function unclaim(admin: Admin, turnId: string, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  const { error } = await admin.from(MESSAGES).update({ background_turn_id: null }).eq("background_turn_id", turnId).in("event_id", eventIds);
  if (error) throw error;
}

async function claimedBy(admin: Admin, turnId: string): Promise<WaitingMessage[]> {
  const { data, error } = await admin.from(MESSAGES).select(WAITING_COLUMNS).eq("background_turn_id", turnId);
  if (error) throw error;
  return ((data ?? []) as WaitingMessage[]).sort((a, b) => a.received_at.localeCompare(b.received_at));
}

async function pickUp(admin: Admin, voice: DayroomVoice, turnId: string, taskId: string, triage: TriageFn): Promise<WaitingMessage[]> {
  const waiting = await waitingMessages(admin, taskId);
  if (waiting.length === 0) return [];
  const sorted = await sortMessages(admin, voice, waiting, triage);
  const mine = await claim(admin, turnId, sorted.left);
  if (mine.length > 0) await sayAck(voice, turnId, mine, sorted.acks);
  return mine;
}

async function projectName(admin: Admin, taskId: string): Promise<string | null> {
  const { data } = await admin.from("tensor_cloud_tasks").select("project_name, title").eq("id", taskId).maybeSingle();
  const row = data as { project_name?: string | null; title?: string | null } | null;
  return row?.project_name || row?.title || null;
}

async function remembered(
  admin: Admin,
  row: BackgroundTurnRow,
  messages: WaitingMessage[],
): Promise<{ memory: string; project: string | null; where: string; owner: string | null }> {
  const [memory, project, where, owner] = await Promise.all([
    memoryForElsewhere(admin, {
      conversationId: threadKey(messages[0]),
      said: messages.map((message) => message.content).join("\n"),
      surface: "dayroom",
      taskId: row.task_id,
      userId: row.user_id,
    }).catch(() => ""),
    projectName(admin, row.task_id).catch(() => null),
    placeOf(admin, messages[0].installation_id, messages[0].room_id).catch(() => "a room"),
    ownerName(admin, row.user_id).catch(() => null),
  ]);
  return { memory, project, where, owner };
}

/** Keeps each thread's exchange in this turn as a conversation in Tensor's memory. */
async function rememberThreads(admin: Admin, voice: DayroomVoice, row: BackgroundTurnRow, messages: WaitingMessage[], result: BackgroundTurnResult): Promise<void> {
  if (result.status !== "completed") return;
  const outcomes = threadOutcomes(result.reply);
  await Promise.all(
    [...byThread(messages)].map(async ([key, said]) => {
      const room = await voice.read({ installationId: said[0].installation_id, roomId: said[0].room_id }).catch(() => []);
      const agentId = await voice.agentId(said[0].installation_id);
      const first = room.findIndex((message) => message.id === said[0].message_id);
      const after = (first >= 0 ? room.slice(first + 1) : [])
        .filter((message) => message.id === said[0].thread_root_id || message.threadRootId === said[0].thread_root_id)
        .filter((message) => agentId && message.author.id === agentId)
        .map((message) => message.text);
      const answer = after.join("\n") || (outcomes.get(key)?.reply ?? "");
      if (!answer || answer === "-") return;
      const where = await placeOf(admin, said[0].installation_id, said[0].room_id).catch(() => "a room");
      await rememberElsewhere(admin, {
        answer,
        conversationId: key,
        // Facts are learned only from the owner's own words; in a room, anyone may be talking.
        learn: false,
        said: `In Dayroom, ${where}:\n${said.map((message) => `${message.author_name ?? "Someone"}: ${message.content}`).join("\n")}`,
        surface: "dayroom",
        taskId: row.task_id,
        turnKey: `${row.id}:${key}`,
        userId: row.user_id,
      });
    }),
  );
}

function conversation(admin: Admin, row: BackgroundTurnRow, voice: DayroomVoice, triage: TriageFn, seen: WaitingMessage[]) {
  const delivered = new Set(seen.map((message) => message.event_id));
  const deps: Partial<BackgroundTurnDeps> = {
    nudges: (wake) => onNudge(row.task_id, wake),
    prepare: async (client) => {
      await client.request("fs/createDirectory", { path: DAYROOM_TOOL_DIR, recursive: true }, 15_000).catch(() => undefined);
      await client
        .request("fs/writeFile", { dataBase64: Buffer.from(dayroomTool(row.task_id)).toString("base64"), path: DAYROOM_TOOL }, 15_000)
        .catch(quietly("Writing the room command"));
      await pickUp(admin, voice, row.id, row.task_id, triage);
      const messages = await claimedBy(admin, row.id);
      if (messages.length === 0) return;
      for (const message of messages) delivered.add(message.event_id);
      const [history, about] = await Promise.all([threadsSoFar(voice, messages), remembered(admin, row, messages)]);
      const prompt = roomPrompt(messages, history, about);
      await admin.from(BACKGROUND).update({ prompt }).eq("id", row.id);
      return prompt;
    },
    tend: async (steer) => {
      await pickUp(admin, voice, row.id, row.task_id, triage);
      const fresh = (await claimedBy(admin, row.id)).filter((message) => !delivered.has(message.event_id));
      if (fresh.length === 0) return;
      if (await steer(steerText(fresh, await threadsSoFar(voice, fresh)))) for (const message of fresh) delivered.add(message.event_id);
    },
  };
  return { delivered, deps };
}

/**
 * Called after each kept message. While a turn on the project's Dayroom messages is queued or
 * running, what came in joins it. Otherwise, after a moment for what follows, everything waiting
 * goes to one turn; what comes too late for it starts the next one.
 */
export async function takeUpRoomMessages(
  admin: Admin,
  cloud: TensorCloudConfig,
  taskId: string,
  options: {
    quietMs?: number;
    run?: (row: BackgroundTurnRow) => Promise<BackgroundTurnResult | void>;
    voice?: DayroomVoice | null;
    triage?: TriageFn;
  } = {},
): Promise<BackgroundTurnRow | null> {
  const quietMs = options.quietMs ?? DAYROOM_QUIET_MS;
  const voice = options.voice === undefined ? dayroomVoice(admin, cloud) : options.voice;
  if (!voice) return null;
  const triage = options.triage ?? triageMessage;

  if (await joinConversation(admin, cloud, taskId, voice, triage, options)) return null;
  if (quietMs > 0) await sleep(quietMs);

  const everything = await waitingMessages(admin, taskId);
  if (everything.length === 0) return null;
  const newest = Date.parse(everything.at(-1)?.received_at ?? "");
  if (quietMs > 0 && Number.isFinite(newest) && Date.now() - newest < quietMs - 500) return null;
  if (quietMs > 0 && (await joinConversation(admin, cloud, taskId, voice, triage, options))) return null;

  const sorted = await sortMessages(admin, voice, everything, triage);
  const waiting = sorted.left;
  if (waiting.length === 0) return null;

  const row = await queueBackgroundTurn(admin, { prompt: roomPrompt(waiting), source: "dayroom", taskId, userId: waiting[0].user_id });
  const mine = await claim(admin, row.id, waiting);
  if (mine.length === 0) {
    await admin.from(BACKGROUND).delete().eq("id", row.id);
    return null;
  }

  const since = Date.now();
  await sayAck(voice, row.id, mine, sorted.acks, await projectName(admin, taskId).catch(() => null));
  const talk = conversation(admin, row, voice, triage, mine);
  const result = await (options.run ?? ((queued) => runBackgroundTurn(admin, cloud, queued, talk.deps)))(row);
  if (!result) return row;

  const had = await claimedBy(admin, row.id);
  const seen = had.filter((message) => talk.delivered.has(message.event_id));
  await unclaim(admin, row.id, had.filter((message) => !talk.delivered.has(message.event_id)).map((message) => message.event_id));
  if (seen.length > 0) {
    await sayHowItWent(voice, row.id, seen, result, since);
    await rememberThreads(admin, voice, row, seen, result).catch(quietly("Remembering the threads"));
  }
  if ((await waitingMessages(admin, taskId)).length > 0) await takeUpRoomMessages(admin, cloud, taskId, { ...options, quietMs: 0, voice });
  return row;
}

async function joinConversation(
  admin: Admin,
  cloud: TensorCloudConfig,
  taskId: string,
  voice: DayroomVoice,
  triage: TriageFn,
  options: Parameters<typeof takeUpRoomMessages>[3],
): Promise<boolean> {
  const going = await activeTurn(admin, taskId);
  if (!going) return false;
  const given = await pickUp(admin, voice, going.id, taskId, triage);
  nudge(taskId);
  if (given.length === 0) return true;
  const still = await activeTurn(admin, taskId);
  if (still?.id === going.id) return true;
  await unclaim(admin, going.id, given.map((message) => message.event_id));
  await takeUpRoomMessages(admin, cloud, taskId, { ...options, quietMs: 0, voice });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Tensor's own words in the room, as it works

/** The command Tensor talks in the room with, written to its machine before each turn on Dayroom messages. */
export function dayroomTool(taskId: string): string {
  const origin = (process.env.NEXT_PUBLIC_APP_URL?.trim() || "https://cencori.com").replace(/\/+$/, "");
  const url = `${origin}/api/tensor/cloud/tasks/${taskId}/dayroom/say`;
  return `#!/usr/bin/env node
// Written by Cencori before each turn on Dayroom messages: do not edit.
import { readFileSync } from 'node:fs'
const URL_ = ${JSON.stringify(url)}
const [command, thread, ...rest] = process.argv.slice(2)
if (command !== 'say' || !thread || rest.length === 0) {
  console.error('Usage: node ' + process.argv[1] + ' say THREAD "message"   (or - to read the message from stdin)')
  process.exit(1)
}
const text = rest.length === 1 && rest[0] === '-' ? readFileSync(0, 'utf8') : rest.join(' ')
let token
try {
  token = readFileSync('/run/tensor/cencori-token', 'utf8').trim()
} catch {
  console.error('This machine has no credential for Tensor.')
  process.exit(1)
}
let response
try {
  response = await fetch(URL_, {
    body: JSON.stringify({ text, thread }),
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(30000),
  })
} catch {
  console.error('Tensor could not be reached. Try again shortly.')
  process.exit(1)
}
const said = await response.json().catch(() => ({}))
if (!response.ok) {
  console.error(typeof said.error === 'string' ? said.error : 'Tensor answered ' + response.status + '.')
  process.exit(1)
}
console.log('Posted in thread ' + thread + '.')
`;
}

/** Says something in a thread for Tensor as it works: only in a thread Tensor is in on this project. */
export async function sayInRoom(
  admin: Admin,
  voice: DayroomVoice,
  taskId: string,
  input: { thread?: unknown; text?: unknown },
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const thread = typeof input.thread === "string" ? input.thread.trim() : "";
  const at = thread.lastIndexOf(":");
  if (at <= 0 || thread.length > 300) return { error: "That is not a thread: give it as shown, <room>:<thread>.", ok: false, status: 400 };
  const roomId = thread.slice(0, at);
  const rootId = thread.slice(at + 1);
  const { data, error } = await admin
    .from(MESSAGES)
    .select("installation_id")
    .eq("task_id", taskId)
    .eq("room_id", roomId)
    .eq("thread_root_id", rootId)
    .order("received_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  const found = (data ?? [])[0] as { installation_id: string } | undefined;
  if (!found) return { error: "Tensor is not in that thread.", ok: false, status: 404 };
  const text = typeof input.text === "string" ? input.text.trim().slice(0, 4000) : "";
  if (!text) return { error: "Say something.", ok: false, status: 400 };
  await voice.post({ installationId: found.installation_id, roomId, rootId }, text, dayroomKey("say", thread, text, String(Math.floor(Date.now() / 60_000))));
  spoken.set(`${taskId}:${thread}`, Date.now());
  return { ok: true };
}

/** Runs a turn the sweep took over from a server that went away, and answers in its threads. */
export async function runAdoptedDayroomTurn(admin: Admin, cloud: TensorCloudConfig, row: BackgroundTurnRow): Promise<BackgroundTurnResult> {
  const result = await runBackgroundTurn(admin, cloud, row);
  const voice = dayroomVoice(admin, cloud);
  if (!voice) return result;
  const messages = await claimedBy(admin, row.id);
  if (messages.length > 0) {
    await sayHowItWent(voice, row.id, messages, result, Date.parse(row.started_at ?? row.created_at) || Date.now());
    await rememberThreads(admin, voice, row, messages, result).catch(quietly("Remembering the threads"));
  }
  return result;
}

/** Messages left waiting by a restart: taken up now, a project at a time. */
export async function sweepDayroomInbox(admin: Admin, cloud: TensorCloudConfig): Promise<number> {
  if (!readDayroomApp()) return 0;
  const before = new Date(Date.now() - 60_000).toISOString();
  const { data, error } = await admin
    .from(MESSAGES)
    .select("task_id")
    .is("background_turn_id", null)
    .is("handled", null)
    .not("task_id", "is", null)
    .lt("received_at", before)
    .limit(100);
  if (error) throw error;
  const tasks = [...new Set(((data ?? []) as Array<{ task_id: string }>).map((row) => row.task_id))];
  for (const taskId of tasks) {
    void takeUpRoomMessages(admin, cloud, taskId, { quietMs: 0 }).catch((failure) => console.error("[Tensor Dayroom] Taking up waiting messages failed", failure));
  }
  return tasks.length;
}
