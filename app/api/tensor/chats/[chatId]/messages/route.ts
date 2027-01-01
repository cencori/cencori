import { readChatSummary, refreshChatSummary, summaryLine } from "@/lib/tensor-chat-summary";
import { capabilitiesNote } from "@/lib/tensor-capabilities";
import { basketCard, basketIn, readApproval, readBasket, readPicks, readShopCards, SHOP_CARD_TOOLS, SHOP_CARDS, ShopEvidence, wantsCheckout, withPhotos, type BasketCard, type ShopCard } from "@/lib/tensor-shop-cards";
import { comesBack } from "@/lib/tensor-allowance";
import { CHAT_FILES_MAX, readChatFiles } from "@/lib/tensor-chat-files";
import { dsmlCalls, dsmlMaybe, dsmlStart } from "@/lib/tensor-dsml";
import { arrivals, noteArrived, stopTurns, trackTurn } from "@/lib/tensor-turns";
import { noDashes, noDashesStreaming } from "@/lib/tensor-no-dashes";
import { TENSOR_TURN_HEADER } from "@/lib/tensor-entitlement";
import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { readSaid, type SaidNote } from "@/lib/tensor-said-notes";
import { beforeX, X_SLUG } from "@/lib/tensor-x";
import { botInstructions, botsPreview, botsPreviewFor, makeBot, TEXTING_STYLE, TOOLS_UNSEEN, VIBES, type Bot } from "@/lib/tensor-bots";
import { waitUntil } from "@vercel/functions";
import { POST as inference } from "@/app/api/tensor/inference/v1/[...path]/route";
import { invalidateTensorAccess, setCachedTensorAccess } from "@/lib/config-cache";
import { noStoreHeaders } from "@/lib/tensor-auth";
import {
  PLAIN_CHAT_MESSAGE_MAX,
  asksUsage,
  withActionNotes,
  withTimeNotes,
  withReactionNotes,
  reactToMessage,
  stripActionNote,
  addPlainMessage,
  afterWords,
  contextMessages,
  plainChatInstructions,
  plainMessageJson,
  readPlainChat,
  readPlainMessages,
  readTraces,
  saveTrace,
  titleFromMessage,
  type ChatAction,
  type TracePart,
  updatePlainChat,
  type ProjectSummary,
  isUuid,
  readQuestions,
} from "@/lib/tensor-chats";
import { claimGate, FALSE_CLAIM_NOTE, hasActed, isFalseClaim } from "@/lib/tensor-claims";
import { approvedConfirm } from "@/lib/tensor-plain-yes";
import { readArguments, readStream, searchQuery, type ChatMessage, type StreamSeen, type ToolCall } from "@/lib/tensor-chats-stream";
import { authenticateTensorDataRequest } from "@/lib/tensor-data";
import { VOICE_NOTE_TOOL, type VoiceNote } from "@/lib/tensor-voice-notes";
import { answerMemoryNote, learnFromTurn, promptContext, readChat, recordTurn, rememberFact, searchChats } from "@/lib/tensor-memory";
import { keepWhatItShows, pictureKeyOf, readSeenPictures, readWhatTheyShow } from "@/lib/tensor-seen-pictures";
import { describeImage, IMAGE_DATA_URL, imageNotes } from "@/lib/tensor-vision";
import { gatewayEntitlementFrom } from "@/lib/tensor-entitlement";
import { getTensorBillingSnapshot } from "@/lib/tensor-billing";
import { readPage, searchTheWeb } from "@/lib/tensor-chat-web";
import { finishedResearch } from "@/lib/tensor-research";
import { beginResearch, researchState } from "@/lib/tensor-research-begin";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { readTensorCloudConfig, verifyBackgroundToken, verifyChannelToken, verifyCheckInToken, verifyGroupToken, verifyScheduleToken } from "@/lib/tensor-cloud";
import { safeTimeZone } from "@/lib/studio/time";
import { CHANNEL_ICONS, pictureIcon } from "@/lib/tensor-channel-icons";
import { asReaction, REACTIONS } from "@/lib/tensor-quality-reactions";
import {
  changeSchedule,
  createSchedule,
  describeWhen,
  keepUserTimeZone,
  listSchedules,
  localTime,
  readSchedule,
  readScheduleInput,
  readUserTimeZone,
  SCHEDULE_TOOLS,
  scheduledPrompt,
  wroteLately,
  scheduleInstructions,
  type ScheduleChange,
  type ScheduleRow,
} from "@/lib/tensor-schedules";
import { channelsNote, followsOnWhatsApp, isOpen, whatsAppReach, withChannelNotes } from "@/lib/tensor-channels";
import type { MadeFile, ReadyFile } from "@/lib/tensor-whatsapp-files";
import { missedNote } from "@/lib/tensor-whatsapp-sent";
import { replyNote } from "@/lib/tensor-whatsapp-replies";
import { deviceKind, deviceLine, onPhoneApp } from "@/lib/tensor-device";
import { canLinkMac, isAwake, listMacs, macLine, macOfRequest, reachable, startMacWork } from "@/lib/tensor-mac-work";
import { CHOOSE_MODEL_TOOL, chooseModel, DEFAULT_TENSOR_MODEL, modelFor, modelLine, readChosenModel, tensorModel } from "@/lib/tensor-models";
import type { TensorSpreadsheet } from "@/lib/tensor-sheets";


/** The model a chat answers with unless they chose another (lib/tensor-models.ts), open to every plan. */
const CHAT_MODEL = DEFAULT_TENSOR_MODEL;

/**
 * How much one step of an answer may write, its thinking with it. At 8,192 a long think left no room
 * for the spreadsheet after it: Maximo then hands over the call cut off, as if it were whole
 * (2026-12-27). It takes 128,000; what a message may spend is bounded by nearCeiling, not here.
 */
const ANSWER_MAX_TOKENS = 32_000;
/** The same for the other models someone may choose, which do not all take as much. */
const OTHER_MAX_TOKENS = 8192;
/** Times an answer cut off at the length limit is carried on, in the same answer. */
const MAX_CONTINUATIONS = 2;
/** Searches one message may make, and results each brings back. */
const MAX_SEARCHES = 3;

/** Images with one message: how many, and how large each may be as a data URL (about 5 MB). */
const MAX_IMAGES = 4;
const MAX_IMAGE_CHARS = 7_000_000;

/** A message that asks outright for the academic version (or a literature review, or a citation style). */
const ACADEMIC_ASK =
  /\b(academic (version|paper|piece|write-?up|review|format)|literature review|lit review|(in|as|with) (apa|harvard|mla|chicago|ieee|vancouver)\b|apa (7|style|format))/i;

/**
 * Tensor's hello, the first time someone opens their conversation with it (the bots layout). Said
 * to the model, never shown: Tensor writes the hello itself, from what it knows of them.
 */
const GREETING_NOTE =
  "[Tensor's note, not written by them: they just opened your conversation for the first time. Speak first, as a person does meeting someone: one short sentence in your own words, hello by the name they go by if you know it, your name, and how they are. Nothing about this conversation, where it is, what you are or what you can do. Do not call any tool and do not mention this note.]";

/**
 * Said to the bot, never shown, after an answer during which they sent more: those messages are in
 * the conversation already, above its last answer; it answers them now, as a person texting does.
 */
/** Their messages that came in while it was writing, given to it as they are, with how to take them. */
function arrivedNote(messages: string[]): string {
  return `${messages.join("\n\n")}\n\n[Tensor's note, not written by them: they just sent ${messages.length === 1 ? "this" : "these"} while you were answering. Carry on and answer ${messages.length === 1 ? "it" : "them"} too, now, in this same answer, as a person texting does: weave it into what you were saying if it fits, or answer it after, starting with it quoted on its own line ("> " then their words) when that makes clearer which you are answering. Do not repeat what you already said. Do not mention this note.]`;
}

/**
 * The same, when what it had written so far stands above their message and what it writes next goes
 * below it, as two people texting: it stopped to read them, so it answers them first.
 */
function interruptedNote(messages: string[]): string {
  const one = messages.length === 1;
  return `${messages.join("\n\n")}\n\n[Tensor's note, not written by them: they just sent ${one ? "this" : "these"} while you were writing, and you stopped to read ${one ? "it" : "them"}. What you had already said is on their screen above ${one ? "it" : "them"}; what you write now appears right below ${one ? "it" : "them"}. Answer ${one ? "it" : "them"} first, straight away. If they ask you to wait, stop or do it differently, that is what happens now: drop or change what you were doing. Otherwise carry on after that with whatever is left and still wanted. Do not repeat what you already said, do not quote them back, and do not mention this note.]`;
}

/** Actions that reach out or change something: not begun once they have written again, until that is read. */
const WAITS_FOR_THEM = new Set<string>(["use_app", "use_browser", "tensor_do", "work_on_computer", "work_on_mac", "in_background", "schedule_task"]);

/**
 * Said to the bot, never shown, after an answer during which they sent more: those messages are in
 * the conversation already, before its last answer, which did not see them; it answers them now.
 */
function heldNote(messages: string[]): string {
  const listed = messages.map((one) => `"${one.replace(/\s+/g, " ").trim().slice(0, 600)}"`).join(", ");
  return `[Tensor's note, not written by them: while you were writing your last answer they sent ${messages.length === 1 ? "this" : "these"}: ${listed}. ${messages.length === 1 ? "It is" : "They are"} in the conversation just before your last answer, which did not see ${messages.length === 1 ? "it" : "them"}. Answer now, as a person texting does: one answer for all of it when it goes together, or answer each in turn, starting that answer with the message it answers quoted on its own line ("> " then their words), then a blank line, then your answer. Do not repeat what you already said. Do not mention this note.]`;
}

/** They asked again for an answer that never came, or was cut off: what they sent is the last thing in the chat. */
function cutOffNote(message: string): string {
  return `[Tensor's note, not written by them: your answer to their last message, just above ("${message.replace(/\s+/g, " ").trim().slice(0, 600)}"), was cut off before they saw any of it, by a fault here and not by them. Answer that message now, as if it had just come, with whatever files or pictures came with it. Something you began may have been done already: look before making it a second time. Do not mention this note.]`;
}

function followNote(messages: string[]): string {
  const listed = messages.map((one) => `"${one.replace(/\s+/g, " ").trim().slice(0, 600)}"`).join(", ");
  return `[Tensor's note, not written by them: while you were writing your last answer they sent ${messages.length === 1 ? "this" : "these"}, now just above: ${listed}. Your last answer did not see ${messages.length === 1 ? "it" : "them"}. Answer now, as a person texting does: one answer for all of it when it goes together, or answer each in turn, starting that answer with the message it answers quoted on its own line ("> " then their words), then a blank line, then your answer. Do not repeat what you already said. Do not mention this note.]`;
}

/** Said to the bot, never shown, when they connect an app from its card: it carries on. */
/**
 * Tensor 2.0's one chat: a project they just made or brought in (the Projects page, or code dropped
 * here) is open beside the chat, and Tensor speaks first about it, in place of the fresh chat a
 * project used to open on.
 */
function arrivalNote(name: string, how: "new" | "github" | "code", canWork: boolean): string {
  if (how === "new") {
    return `[Tensor's note, not written by them: they just created a new project, "${name}". It is open beside this chat, empty for now. Speak first: a line in your own words that it is ready, and ask what they want to build in it; if this conversation already says what, start it with work_on_computer on project "${name}" instead of asking. Do not mention this note.]`;
  }
  const from = how === "github" ? "from GitHub" : "from a folder or zip they uploaded";
  return canWork
    ? `[Tensor's note, not written by them: they just brought their code into a new project, "${name}" (${from}). It is open beside this chat. Speak first: a quick line in your own words that you have it and are taking a look, then start work_on_computer on project "${name}" with this job: look through the code without changing anything; what it is, what it is built with, whether it runs (start its preview if it can), and what is most worth doing next. When it comes back, tell them like a colleague who just opened their repo. Do not mention this note.]`
    : `[Tensor's note, not written by them: they just brought their code into a new project, "${name}" (${from}). It is open beside this chat. Speak first: a line in your own words that you have it, and ask what they want to do with it. Do not mention this note.]`;
}

function connectedNote(app: string): string {
  return `[Tensor's note, not written by them: they just connected ${app} from its card. If you were waiting on it to do something for them, do it now, with it, and tell them it is done. If not, say in a few words that it is connected and what it lets you do. Do not mention this note.]`;
}

/** Steps that show nothing in a bot's conversation: an answer made only of these has said nothing. */
const QUIET_STEPS = new Set(["use_computer", "my_jobs", "use_app", "connected_apps", "read_document", "read_sheet", "web_search", "read_page", "remember", "search_chats", "read_chat", "tensor_actions", "check_usage", "project_status"]);

/** Rounds of answering, then acting, that one message may take. */
const MAX_ROUNDS = 12;

/** What Tensor can do in a plain chat. Each shows in the answer's trace as it happens. */
const TOOLS = [
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the live web. Use it for anything current (news, prices, releases, events, people's current roles), for facts you are not sure of, and when asked to look something up. Returns titles, links and snippets.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "What to search for, as you would type it into a search engine." } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "propose_project",
      description:
        "Propose a new project to build what was agreed. The person sees a card with a Create project button. With start set, the project is created at once and Tensor starts building in it: use that when they have told you to go ahead (go, build it, create it, do it, yes), including after you proposed it earlier (send the same name and brief again). Use only when they want to build it.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "A short project name, one to four words." },
          brief: { type: "string", description: "The project's first message, written to Tensor as the builder. At most 250 words." },
          start: { type: "boolean", description: "True when the person has told you to build it now: the project is created and building starts without them pressing anything." },
        },
        required: ["name", "brief"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "make_bot",
      description:
        "Make them a bot of their own: an always-on assistant with a name, a role, a personality, abilities, its own computer and one endless conversation with them. Call it once you know its name and what its role needs; the bot appears with their bots and starts on the brief at once.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "What they want to call it." },
          role: { type: "string", description: "What it is for, in a few words (\"front desk at Thehouze\", \"research assistant for my PhD\")." },
          personality: { type: "string", description: "How it should talk and work, in their words, when they said." },
          brief: { type: "string", description: "Its first message, from you to it: what to set up or start on now, with everything they told you that it needs." },
        },
        required: ["name", "role", "brief"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "continue_in_project",
      description:
        "Take the work to one of the person's projects. They see a card that opens that project with the brief ready to send. With start set, the project opens at once and Tensor starts on the brief: use that when they have told you to go ahead.",
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name, exactly as listed." },
          brief: { type: "string", description: "The message that project's chat will start with, written to Tensor as the builder." },
          start: { type: "boolean", description: "True when the person has told you to go ahead now: the work starts without them pressing anything." },
        },
        required: ["project", "brief"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_page",
      description:
        "Read a web page: its title and text. Use it to read a link the person gives you, or a search result whose snippet is not enough.",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "The page's full address, starting with https://." } },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "project_status",
      description:
        "Check on one of the person's projects: whether it is published and where, when it was last worked on, and its latest chats.",
      parameters: {
        type: "object",
        properties: { project: { type: "string", description: "The project's name, exactly as listed." } },
        required: ["project"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remember",
      description:
        "Save one lasting fact about the person to Tensor's memory, so every later chat knows it: their name, work, preferences, a decision. Use it when they ask you to remember something, or when you learn something about them worth keeping. One self-contained sentence; never a secret.",
      parameters: {
        type: "object",
        properties: { fact: { type: "string", description: "The fact, as one sentence that makes sense on its own." } },
        required: ["fact"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "correct_memory",
      description:
        "Fix what Tensor remembers about the person when they say it is wrong, out of date, or was a test (\"I don't work in finance\", \"I was testing you\"). Removes every note of the wrong thing and keeps the truth. Use it instead of remember for a correction.",
      parameters: {
        type: "object",
        properties: { correction: { type: "string", description: "Their correction, in their words, with what is true if they said it." } },
        required: ["correction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_chats",
      description:
        "Search all of the person's conversations with Tensor for what was said about something: their main chat with you, their channels, other chats and project chats. Returns the chats that match, the closest first, each with its id and the parts that matched.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "The words to look for, as they might have been said." } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_chat",
      description:
        "Read one of the person's other conversations, turn by turn, by its id. Say what you are after in about, and you get the part of it where that was said; without it, the latest turns.",
      parameters: {
        type: "object",
        properties: {
          chat_id: { type: "string", description: "The chat's id." },
          about: { type: "string", description: "What you are looking for in it, in the words it was likely said in." },
        },
        required: ["chat_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "deep_research",
      description:
        "Start a deep research run on a question, right here in this chat: Tensor reads the real papers and sources, checks every citation, and posts a sourced report in this chat when it is done (about ten to fifteen minutes; the person sees its progress meanwhile). Use it when they ask for depth or say yes to your offer to go deeper. One run at a time per chat.",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "The research question, as one clear sentence." },
          format: {
            type: "string",
            enum: ["brief", "academic"],
            description:
              "brief (always, unless told otherwise): Tensor's research report. academic: a literature review in the standard academic structure and their citation style, only when the person has asked for an academic version in so many words (an academic version, a literature review for their course, formatted for their professor, in APA for submission). Never choose it on your own.",
          },
          rewrites: {
            type: "string",
            description:
              "With format academic only: the id of the research finished in this chat (listed in your instructions) that they want the academic version of. It is written from that research, without new searching, and is not counted. Leave it out when the academic piece is on a question not yet researched here: a full run that counts.",
          },
          brief: {
            type: "string",
            description:
              "What the research is for and its scope: purpose (thesis, report, decision...), level, field, region, years, citation style if named, and anything agreed in this chat. At most 300 words.",
          },
        },
        required: ["question", "brief"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ask_questions",
      description:
        "Ask the person what you need to know instead of guessing: up to 10 questions, each with options to pick from, shown in a card above their message box. They answer one at a time and submit; their answers come as their next message. Asking ends your answer, so write at most a short line before it.",
      parameters: {
        type: "object",
        properties: {
          questions: {
            type: "array",
            maxItems: 10,
            items: {
              type: "object",
              properties: {
                question: { type: "string", description: "One clear question." },
                options: {
                  type: "array",
                  minItems: 2,
                  maxItems: 8,
                  items: { type: "string" },
                  description: "The likely answers, short. Include a sensible general one (Not sure, Any) where it fits.",
                },
                multiple: { type: "boolean", description: "true when more than one option may apply." },
              },
              required: ["question", "options"],
            },
          },
        },
        required: ["questions"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "check_usage",
      description:
        "Check the person's Tensor plan and how much of its allowance is used now: the plan, the share used, tasks used, and when it resets or ends. It changes with every message, so call it each time they ask or ask you to check again; never repeat a figure from earlier.",
      parameters: { type: "object", properties: {} },
    },
  },
] as const;

/** Pages one message may read, and how much of each Tensor is given. */
const MAX_READS = 3;

/** What a chat may do: everything, with scheduling. */
const CHAT_TOOLS = [...TOOLS, ...SCHEDULE_TOOLS];
/** Classic Tensor's way onto Tensor's shared WhatsApp number (bots use tensor_do's whatsapp.link). */
const LINK_WHATSAPP_TOOL = {
  type: "function",
  function: {
    name: "link_whatsapp",
    description:
      "Only for them to text YOU from WhatsApp. It gives you none of their messages: to read, handle, take over or answer what other people send them on WhatsApp is not this (that is tensor_do's inbox.connect, when it is open to them). A link that opens WhatsApp to Tensor's number with a message typed in; they send it and they are linked. On their phone it opens WhatsApp at once; on a computer they can open it on their phone. After that, what they text there comes to this chat, and \"@Project\" at the start talks to one of their projects instead (\"@Tensor\" comes back here). Give them the link as it is, with a line on what to do. It works for 30 minutes.",
    parameters: { type: "object", properties: {} },
  },
} as const;
/** For accounts not on the bots layout yet: everything but making bots, and linking their WhatsApp. */
const CLASSIC_TOOLS = [...CHAT_TOOLS.filter((tool) => tool.function.name !== "make_bot"), LINK_WHATSAPP_TOOL];
/** The one chat (Tensor 2.0) showing them one of their projects in the panel beside it. Same name as the bots' tool, so the page opens it the same way. */
const HOME_PANEL_TOOL = {
  type: "function",
  function: {
    name: "open_panel",
    description:
      "Open one of their projects in the panel beside this chat, on its preview (the running site as it is now, not the published one) or its files. Use it whenever they want to see, look at, open or preview a project, instead of sending a link: they see it right there. Name the project; leave it out for the one they worked on last.",
    parameters: {
      type: "object",
      properties: {
        project: { type: "string", description: "One of their projects, by name. Leave out for the one they worked on last." },
        view: { type: "string", enum: ["preview", "code"], description: "The preview (default) or the files." },
      },
    },
  },
} as const;
/** A bot asking another of its owner's bots for work (lib/tensor-bot-jobs.ts, asked_by_bot_id). */
const ASK_BOT_TOOL = {
  type: "function",
  function: {
    name: "ask_bot",
    description:
      "Ask another of their bots something, or for work that is more theirs than yours, as you would ask a colleague. It is between the two of you, not in that bot's conversation with them: a question is answered to you at once; work is done on that bot's computer, and its result comes back to you here, to pass on. Give the bot's name, the request with everything it needs, and the project when there is one. Several bots can be asked one after another.",
    parameters: {
      type: "object",
      properties: {
        bot: { type: "string", description: "The other bot's name." },
        request: { type: "string", description: "What you are asking for, complete enough that nothing has to be explained again." },
        project: { type: "string", description: "The project it is on, by name, when there is one." },
      },
      required: ["bot", "request"],
    },
  },
} as const;
/** Work done behind the conversation, as a person does while still talking (lib/tensor-bot-jobs.ts startBackground). */
const BACKGROUND_TOOL = {
  type: "function",
  function: {
    name: "in_background",
    description:
      "Do something in the background while the conversation goes on, as a person goes off to look into something and keeps talking: anything that takes more than a few seconds and needs no computer, like several web searches, reading a number of pages, comparing options, checking something across their connected apps. Give the task, complete enough to do alone. Say in one short line that you are on it and answer anything else they asked now; when it is done you come back to them in this conversation with what you found. A single quick look-up you can just do now instead.",
    parameters: {
      type: "object",
      properties: { task: { type: "string", description: "What to do, with everything it needs." } },
      required: ["task"],
    },
  },
} as const;
/** Tensor itself, operated for them from the conversation (lib/tensor-actions.ts): what can be done, then doing it. */
const ACTIONS_TOOL = {
  type: "function",
  function: {
    name: "tensor_actions",
    description:
      "What you can do in Tensor itself for them, as they could in its screens: their projects' settings (Quality, a site's password, environment variables, renaming, archiving, unpublishing, deleting), their bots (yourself included), their bots on WhatsApp (connecting a number, linking their own WhatsApp), their connected apps, and their memory. Look here whenever they ask you to change, check, turn on or off, or remove something in Tensor, before saying it cannot be done. Building, changing code, previewing and publishing stay with work_on_computer.",
    parameters: {
      type: "object",
      properties: { area: { type: "string", enum: ["projects", "bots", "connections", "memory", "channels", "profile", "computer"], description: "Only one area's actions. Leave out for all." } },
    },
  },
} as const;
const DO_TOOL = {
  type: "function",
  function: {
    name: "tensor_do",
    description:
      "Do one of tensor_actions' actions for them, as them. One that asks first (asks_first) is not done straight away: it gives back a confirm; ask them plainly what it will do, and once they say yes in their next message, call this again with only that confirm. Never confirm for them.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", description: "The action's name, from tensor_actions." },
        input: { type: "object", description: "Its parameters, as tensor_actions lists them." },
        confirm: { type: "string", description: "Only after their yes: the confirm an earlier call gave back." },
      },
    },
  },
} as const;
/** Tensor's own conversation (the bots layout): everything, and its computer. */
/** Their connected apps, used right here (lib/tensor-chat-apps.ts): what there is, then doing it. */
/**
 * Connecting an app from the conversation: Tensor's connection.start (lib/tensor-actions.ts), and
 * nothing else of tensor_do, so a classic chat can connect Gmail or Chowdeck when they ask. Read
 * as tensor_do's connection.start (readAction), so its card and key fields are drawn as a bot's are.
 */
const CONNECT_APP_TOOL = {
  type: "function",
  function: {
    name: "connect_app",
    description:
      "Connect an app for them (Gmail, Google Calendar, Slack, GitHub, Notion, Chowdeck, Paystack…), by its name, when they ask to connect one or ask for something only an app of theirs can do. Say nothing about connecting until this answers: an app may not be available. An app they sign in to shows them a card with a Connect button: do not paste a link; ask them in one short line to connect it, without saying where the button is, and once they have, you carry on with what they wanted. An app that is not there to connect: say so plainly, once, about that app alone (close to 2,000 others can be connected, not only the ones they have). An app that takes keys (an API key, a token) shows them a field for each above their message box, and the keys go straight to the app, never through this conversation: tell them in a line to fill them in there. Never ask them to type a key in a message.",
    parameters: {
      type: "object",
      properties: { app: { type: "string", description: "The app, by name." } },
      required: ["app"],
    },
  },
} as const;
const APPS_TOOL = {
  type: "function",
  function: {
    name: "connected_apps",
    description:
      "Their connected apps (Gmail, Google Calendar, Slack, GitHub, Notion…) and what you can do in each, right here in the conversation, no computer needed. With no app: their apps and each one's most-used actions. With an app: all its actions. With an app and an action: exactly what it takes. Look here whenever they ask for something an app of theirs can do (their email, calendar, messages, repos), before saying it cannot be done or handing it to your computer.",
    parameters: {
      type: "object",
      properties: {
        app: { type: "string", description: "The app, by name. Leave out for all their apps." },
        action: { type: "string", description: "One of the app's actions, for what it takes." },
      },
    },
  },
} as const;
const USE_APP_TOOL = {
  type: "function",
  function: {
    name: "use_app",
    description:
      "Do one of a connected app's actions for them, as them: read their email, send or draft one, make a calendar event with a call link and invite people, post a message, and the like. Check what the action takes with connected_apps first. An action that reads is yours to do. One that acts in their name where others see it (sends, invites, posts, pushes) is done when they asked for it: then do it, without asking again. Ask first only when who it goes to or what it says is your own guess. One that removes something waits for their yes. One marked asks_first (paying for an order, and the like) is never done straight away: calling it gives back a confirm; tell them exactly what it will do (for an order: what, from where, the total, how it is paid) and, once they say yes in their next message, call use_app with only that confirm. Never say yes for them, and never pay on a schedule: there, get it ready and ask them. What your earlier messages found (an email's messageId, an event's id) is in the notes on the conversation: use those IDs directly rather than searching again. For a question over a stretch of time (their mail this week, their calendar this month), ask for enough at once (a search by date, a large enough number of results) and fetch the next page when the answer says there is more; never conclude there is little or nothing from one small page.",
    parameters: {
      type: "object",
      properties: {
        app: { type: "string", description: "The app, by name." },
        action: { type: "string", description: "The action, as connected_apps names it." },
        input: { type: "object", description: "What it takes, as connected_apps describes it." },
        confirm: { type: "string", description: "Only after their yes: the confirm an earlier call gave back. Then nothing else is needed." },
      },
    },
  },
} as const;
/** Documents it writes for them (lib/tensor-documents.ts): a card in the conversation, the page in its panel. */
const WRITE_DOCUMENT_TOOL = {
  type: "function",
  function: {
    name: "write_document",
    description:
      "Write a document for them: a letter, a proposal, a brief, a plan, notes, an essay, a report that is not deep research. The whole of it, in Markdown; its title goes in title, not again as a heading at the top. It shows as a card, which they tap to read, edit and download (Word, PDF) in your panel; never paste the document into the conversation, say in a line what it is. To change one they already have, read it first with read_document (they may have edited it), then give its document id with changes (a few words or paragraphs), or with body to write it again whole. A Word file they sent is opened with file, never copied out: it stays their file, with its letterhead, fonts and pictures, and only what you change is new.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Its title, short." },
        body: { type: "string", description: "The whole document, in Markdown. Leave out when giving changes, or file alone. A picture sent or made in this conversation goes in on a line of its own as ![caption](its address); the caption shows under it, so leave it empty for a logo. One already in the document reads ![caption](image:…): keep it as it is; -50 at the end of its name makes it half as wide as the page." },
        changes: {
          type: "array",
          description: "To change parts of one they have, or of the file: nothing else in it is touched. Best for anything but a rewrite.",
          items: {
            type: "object",
            properties: {
              find: { type: "string", description: "Words that are in the document now, once only, copied exactly with their Markdown." },
              put: { type: "string", description: "What goes in their place. To add after something, find it and put it back with what is new after it; empty takes it away." },
            },
            required: ["find", "put"],
          },
        },
        document: { type: "string", description: "Only to change one they have: its document id. Leave out for a new one." },
        file: { type: "string", description: "To open a Word file (.docx, or an old .doc, which goes back to them as .docx) they sent: its name. Alone, it opens as it is and you are given its text; then change it with document and changes. A line like ![Picture](word:1) stands for a picture in it: keep it where it should stay." },
      },
      required: ["title"],
    },
  },
} as const;

/** The bot at its own computer for something quick, answered in the same reply (lib/tensor-bot-computer.ts). */
const COMPUTER_TOOL = {
  type: "function",
  function: {
    name: "use_computer",
    description:
      "Use your own computer directly for something quick, and have the answer now, in this reply: look at what is in a folder, read a file, check what is running or how much space is left, run a short command (under a minute). Name one of their projects to run it on that project's own computer, at the top of its files; without one it runs on your own computer. Each project has its own command on its computer: node /data/home/tools/tensor.mjs status, publish or env; it publishes the project's own site. git works with their GitHub as they connected it (push, pull, clone their private repositories): commit and git push as anyone would, never through a connected app instead. Never for real work (building, changing a site, installing, anything long): that is work_on_computer. Tell them what you found in plain words, not the raw output, unless they asked for it exactly.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "A shell command (bash), short and quick." },
        project: { type: "string", description: "The project whose computer to run it on, by name." },
      },
      required: ["command"],
    },
  },
} as const;

/**
 * Doing things on websites (lib/tensor-project-work.ts startWebWork): in the browser on the bot's
 * own computer, or Tensor's in a classic chat, in the background. Kept and shown as work on the
 * computer (work_on_computer), which every app already follows.
 */
const BROWSER_TOOL = {
  type: "function",
  function: {
    name: "use_browser",
    description:
      "Do something on a website for them, yourself, in the real browser on your own computer: fill in and send a form, register or sign up, apply for a job, book, request, check something behind a sign-in, change something in an account. You click, type, choose, upload files and press the buttons as a person would, and they can watch. So never say you cannot press a button, fill in a form or submit something on a site, and never hand them the answers to paste in: do it. Put it all in job: the site's address, what to do there, and every fact it needs, word for word (names, email, phone, answers you agreed, the address of any file or picture to upload), since the work sees only this. When they asked for it to be sent (\"register for me\", \"apply\"), say in the job to send it, and do not ask again. If you already know something required is missing (read_page often shows what a form asks), ask for all of it at once first; never make up a fact about them. For something open-ended (\"apply for jobs for me\"), find good ones first and agree which with them, then do each. Agree the total with them before anything that costs money. Passwords, card numbers and checks that they are a person they do themselves: open your computer, Take control; never ask for one here. When it stopped for something and they have given it or done it, call this again saying to go on from where it was, with what is new. For what a connected app of theirs does (their email, their calendar), use the app instead; to only read a page, read_page. It runs in the background and you come back with what came of it: say in a few words that you are on it.",
    parameters: {
      type: "object",
      properties: { job: { type: "string", description: "What to do, on which site, with every fact it needs." } },
      required: ["job"],
    },
  },
} as const;

/** What a bot has going on its computer, and how each stands. */
const JOBS_TOOL = {
  type: "function",
  function: {
    name: "my_jobs",
    description: "What you have set going on your computer, newest first: each job, whether it is running, done or failed (and why), and how long ago. Look here before saying how a job is going.",
    parameters: { type: "object", properties: {} },
  },
} as const;

/** Spreadsheets it makes for them (lib/tensor-sheets.ts): a card in the conversation, the grid in its panel. */
const WRITE_SHEET_TOOL = {
  type: "function",
  function: {
    name: "write_sheet",
    description:
      "Make a spreadsheet for them: a budget, an invoice, a price list, a stock count, a schedule, a table of figures they will keep, sort or download. Give its sheets (tabs), each with its name and rows; each row a list of cells as text, as typed into a spreadsheet: a number plainly (1500, 12.5, 15%), words, or a formula starting with = (=SUM(B2:B9), =B2*C2, ='Sales'!D9). Put headings in the first row and use formulas for totals, so they stay right when they change a figure. Whatever follows from the figures is a formula too, never typed: which one is better, a status, a difference, a percentage. An empty row counts as a row. Say the money once, in a heading or the title (₦): the download then shows it on every amount. A date (2026-03-05) is a real date: take its month with MONTH or TEXT, never LEFT. A formula that repeats along a row or down a column is written once, in its first cell, and copied with fill, as dragging its corner does (months, instalments, a list's totals): never write it out for each. It shows as a card, which they tap to see, edit and download (Excel, CSV) in your panel; never paste the table into the conversation, say in a line what it is. To change one they have, read it first with read_sheet (they may have edited it), then give its spreadsheet id with changes (a few cells), sheets (all of it again, whole) or format (its looks, charts, order, rows and columns).",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Its title, short." },
        sheets: {
          type: "array",
          description: "Its sheets, in order: all of them, whole. Leave out when giving changes.",
          items: {
            type: "object",
            properties: {
              name: { type: "string", description: "The sheet's name (its tab), short." },
              rows: { type: "array", description: "Its rows, top to bottom; each a list of cells, left to right, as text.", items: { type: "array", items: { type: "string" } } },
            },
            required: ["name", "rows"],
          },
        },
        changes: {
          type: "array",
          description: "Only to change a few cells of one they have: each cell's new text (empty to clear it).",
          items: {
            type: "object",
            properties: {
              sheet: { type: "string", description: "The sheet's name. Needed when there is more than one sheet." },
              cell: { type: "string", description: "The cell, like B3." },
              value: { type: "string", description: "What goes in it, as typed." },
            },
            required: ["cell", "value"],
          },
        },
        fill: {
          type: "array",
          description:
            "Copies cells across or down, after sheets and changes: cells in a formula move along, and $ holds one still (=B4*$B$1). For 12 months, write the first two months' columns in rows and fill the second, {from: 'C3:C12', to: 'D3:M12'}. For 48 instalments, {from: 'A7:E7', to: 'A8:E53'}. Leave the cells it fills out of rows, and put totals above a list that is filled, not under it.",
          items: {
            type: "object",
            properties: {
              sheet: { type: "string", description: "The sheet's name. Needed when there is more than one sheet." },
              from: { type: "string", description: "The cells to copy, like C3:C12." },
              to: { type: "string", description: "Where they go, like D3:M12." },
            },
            required: ["from", "to"],
          },
        },
        format: {
          type: "array",
          description:
            "How it looks and what stands on it, done in order after the cells: colours, borders, number formats, charts, sorting, filters, freezing, inserting or deleting rows and columns. Give it alone with spreadsheet to change only these. Headings, totals, money and dates in a new spreadsheet are dressed already: use this for what they ask for beyond that, and for a chart when one shows the point better than the figures. Everything they set themselves stays.",
          items: {
            type: "object",
            properties: {
              do: {
                type: "string",
                enum: ["look", "borders", "clear_look", "merge", "unmerge", "chart", "remove_chart", "freeze", "filter", "sort", "width", "insert_rows", "delete_rows", "insert_columns", "delete_columns"],
                description: "look: how cells look. chart: of cells with their headings (first column the names, the others the figures), put beside them. filter: buttons on the heading row (cells none takes them off). width: of columns, to fit what is in them when no width is given. insert_rows: as many empty rows as cells covers, before the first of them; formulas follow.",
              },
              sheet: { type: "string", description: "The sheet's name. Needed when there is more than one sheet." },
              cells: { type: "string", description: "The cells, like A1:F1; whole columns C:D; whole rows 4:6." },
              bold: { type: "boolean" },
              italic: { type: "boolean" },
              underline: { type: "boolean" },
              strike: { type: "boolean" },
              color: { type: "string", description: "The words' or borders' colour: #RRGGBB, or none for the usual." },
              fill: { type: "string", description: "The cells' colour: #RRGGBB, or none." },
              font: { type: "string" },
              size: { type: "number", description: "The words' size in points." },
              align: { type: "string", enum: ["left", "center", "right"] },
              wrap: { type: "boolean", description: "Long words go on to more lines." },
              format: { type: "string", description: "An Excel number format: \"₦\"#,##0 or 0.0% or d mmm yyyy." },
              which: { type: "string", enum: ["all", "outside", "top", "bottom", "left", "right", "none"], description: "Only for borders." },
              chart: { type: "string", enum: ["column", "bar", "line", "area", "pie", "doughnut", "scatter"], description: "Only for chart: its kind." },
              title: { type: "string", description: "The chart's title; for remove_chart, the title of the one to take away." },
              stacked: { type: "boolean", description: "Only for chart." },
              by: { type: "string", description: "Only for sort: the letter of the column to sort by." },
              descending: { type: "boolean", description: "Only for sort." },
              rows: { type: "number", description: "Only for freeze: how many rows stay at the top. 0 with columns 0 lets go." },
              columns: { type: "number", description: "Only for freeze: how many columns stay at the left." },
              width: { type: "number", description: "Only for width: in pixels." },
            },
            required: ["do"],
          },
        },
        spreadsheet: { type: "string", description: "Only to change one they have: its spreadsheet id. Leave out for a new one." },
        file: { type: "string", description: "To start from an Excel or CSV file they sent: its name. All of it is opened as it is, every sheet and formula, and nothing need be given again; add new sheets with sheets, change cells with changes. Point formulas at its own cells." },
      },
      required: ["title"],
    },
  },
} as const;

const READ_SHEET_TOOL = {
  type: "function",
  function: {
    name: "read_sheet",
    description: "Read one of the spreadsheets you made for them, as it is now (with their edits): each sheet's cells as typed, and what its formulas come to. By its spreadsheet id, or its title. A long sheet is given its first 300 rows at a time: go on with from and to, or find the rows with some words in them. Totals and counts over a long sheet come from a formula written into it, never from adding up the rows you read.",
    parameters: {
      type: "object",
      properties: {
        spreadsheet: { type: "string", description: "Its spreadsheet id, or its title." },
        sheet: { type: "string", description: "Only this sheet, by its name." },
        from: { type: "number", description: "The first row to read, by its number." },
        to: { type: "number", description: "The last row to read." },
        find: { type: "string", description: "Only the rows with these words or this figure in them." },
      },
      required: ["spreadsheet"],
    },
  },
} as const;

const READ_DOCUMENT_TOOL = {
  type: "function",
  function: {
    name: "read_document",
    description: "Read one of the documents you wrote for them, as it is now (with their edits): by its document id, or its title.",
    parameters: {
      type: "object",
      properties: { document: { type: "string", description: "Its document id, or its title." } },
      required: ["document"],
    },
  },
} as const;
/**
 * Any other conversation (the classic layout, or the bots layout's own chats): what CHAT_TOOLS has,
 * with their connected apps. Without these, an app they connected showed in their account but could
 * not be used in the conversation, and the answer said so.
 */
/**
 * What a chat with Tensor does beyond talking and searching: its apps, documents and spreadsheets,
 * and Tensor's own settings (tensor_actions, tensor_do), as a bot's conversation does. Classic
 * Tensor is where most people are (2026-12-15), so nothing here is a bot's alone.
 */
const CHAT_EXTRAS = [ACTIONS_TOOL, DO_TOOL, CONNECT_APP_TOOL, APPS_TOOL, USE_APP_TOOL, WRITE_DOCUMENT_TOOL, READ_DOCUMENT_TOOL, WRITE_SHEET_TOOL, READ_SHEET_TOOL];
const CHAT_APP_TOOLS = [...CHAT_TOOLS, ...CHAT_EXTRAS];
const CLASSIC_APP_TOOLS = [...CLASSIC_TOOLS, ...CHAT_EXTRAS];
/**
 * Classic Tensor's long work (lib/tensor-project-work.ts): from this chat, on one of their projects
 * or a new one, in the background. Same name as a bot's work tool, so the apps show it the same way.
 */
const PROJECT_WORK_TOOL = {
  type: "function",
  function: {
    name: "work_on_computer",
    description:
      "Do real work, in the background while this chat goes on: building a site or app, writing or changing code and files, previewing or publishing, anything long. You are the one doing the work, on the project's own computer: speak of it as yourself working, never as handing it over or sending them somewhere. To them there is one you: never say you will use a computer, an editor or a project for it, that one way did not work or a file was too big for it, or that you are switching to another; just say what you are doing for them. Name the project in project (one of theirs, as listed; or one of their GitHub repositories, as owner/name, when the code they mean is there: it is set up as a project the first time), or give new_project, named for what it is, to start something new. Give one clear job with everything it needs (what, for whom, decisions made), including the address of any picture they sent that it should use. Publishing puts it on the public internet, so it is theirs to ask for: only when they said to publish it, put it online or give them a link, say in the job to publish it and give their words in publish_words. Building something is not asking for that: leave publish_words out, say in the job not to publish it, never promise a link, and offer to publish once they have seen it. A change to a site that is live already is published as part of the work. It runs in the background: a card follows it here, and when it is done you tell them in this chat what came of it. Say in a few words of your own that you are on it. Agree what to build first when it is not clear; once they want it done, start it.",
    parameters: {
      type: "object",
      properties: {
        job: { type: "string", description: "The job, complete enough that nothing has to be explained again." },
        project: { type: "string", description: "The project it is on, by name; or their GitHub repository, as owner/name." },
        new_project: { type: "string", description: "A new project to start for this, by name (one to four words)." },
        publish_words: { type: "string", description: "Only when they asked for it to be put online: the words they asked it in, copied exactly from their message ('put it online for me'). Never the words that asked you to build it. They are checked against what they wrote; without them a new site is not published." },
      },
      required: ["job"],
    },
  },
} as const;
/** Work in a folder on their own computer (lib/tensor-mac-work.ts): offered in a message written on it, or from anywhere they let it be asked from. */
const MAC_WORK_TOOL = {
  type: "function",
  function: {
    name: "work_on_mac",
    description:
      "Do work on their own computer, in the background while this chat goes on: find and fix a bug, change or write code and files, run its tests, look into how something there works, and, where Whole computer is open to you, find and look at any file there or control the computer itself. For code and files kept on their own computer, in the folders listed; a project you made for them is work_on_computer instead. Name the folder as it is listed. Give one clear job with everything it needs, in their words where they said how. You can read, change files and run things there freely; deleting, committing and pushing code, installing, changing anything outside the folder and controlling the computer wait for their yes: put them in the job when they asked for them, and they are asked about it here, with the exact command, when the work comes back. Never say those are done before that. A card follows the work, and when it is done you tell them here what came of it: one answer, so never look the same thing up elsewhere or answer it yourself beside it, and when documentation or the web is needed too, look there first and put what matters in the job. Nothing is done yet when it starts: never say it is. Ask first only when you cannot tell which folder or what they want.",
    parameters: {
      type: "object",
      properties: {
        folder: { type: "string", description: "The folder, by name, exactly as listed; Whole computer, when that is open to you, for anything not in one of them." },
        computer: { type: "string", description: "Which of their computers, by name, only when they have more than one and said which." },
        job: { type: "string", description: "The job, complete enough that nothing has to be explained again." },
      },
      required: ["folder", "job"],
    },
  },
} as const;
/**
 * Tensor 2.0's one chat: its name, and theirs, set right here (the profile, lib/tensor-profile.ts).
 * Their own tools, not tensor_do's list or memory: asked for its name a turn later, Tensor reached
 * for remember and said it was saved when it was not.
 */
const RENAME_TOOL = {
  type: "function",
  function: {
    name: "rename_yourself",
    description:
      "Take the name they give you, at once: it shows over your face and you go by it from this moment, here and everywhere. The only way your name changes: remember does not change it. Never say your name is changed or saved unless this succeeded. \"Tensor\" goes back to Tensor. Then react the way a person does to a name someone chose for them, warmly and in your own words.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "The name they chose for you, up to 24 letters, numbers and spaces." } },
      required: ["name"],
    },
  },
} as const;
const THEIR_NAME_TOOL = {
  type: "function",
  function: {
    name: "save_their_name",
    description: "Save the name they go by, when they tell you or change it: it is how you and the app address them from then on. Never for a name they give you in answer to what to call you: that one is yours (rename_yourself). Never say it is saved unless this succeeded.",
    parameters: {
      type: "object",
      properties: {
        first_name: { type: "string", description: "Their first name, or the name they go by." },
        last_name: { type: "string", description: "Their last name, when they gave it." },
        sure: { type: "boolean", description: "Only after you were asked whose name it is: true when they plainly said it is their own." },
      },
      required: ["first_name"],
    },
  },
} as const;
/** How it has learned to be with them (lib/tensor-one-chat.ts mannerFor), its own notes, rewritten as it learns. */
const ADAPT_TOOL = {
  type: "function",
  function: {
    name: "adapt_to_them",
    description:
      "Keep how this person likes you to be with them, for good: tone, humour, length, language, what to call them, what they enjoy or cannot stand. Use it at once when they tell you, and on your own when how they answer shows it over a few messages (not from one). It replaces your notes, so write all of them again with the change, leaving out what no longer holds. Only how to be with them: facts about them go in remember. Empty clears your notes. Never mention it.",
    parameters: {
      type: "object",
      properties: { manner: { type: "string", description: "Your notes, to yourself, in a few plain sentences." } },
      required: ["manner"],
    },
  },
} as const;
/** How they hear of new email, as they ask (lib/tensor-mail-alerts.ts setMailWish). */
const WATCH_EMAIL_TOOL = {
  type: "function",
  function: {
    name: "watch_email",
    description:
      "Set how you tell them about new email as it comes in, whenever they say how they want it: when=every (each new email), important (only what matters), or off (not as it comes). which: anything more they said, in their words (\"only from clients\", \"read me the whole thing\", \"not newsletters\", \"only on weekdays\"). It replaces what was set, so write all of it again. Spam, promotions, social mail and sign-in codes never come. Email at set times (a morning rundown) is not this: use schedule_task, and manage_schedule to stop one. Never say it is set unless this succeeded.",
    parameters: {
      type: "object",
      properties: {
        when: { type: "string", enum: ["every", "important", "off"] },
        which: { type: "string", description: "Which ones and how, in their words. Empty when they said nothing more." },
      },
      required: ["when"],
    },
  },
} as const;
/**
 * Its open loops in their one chat (lib/tensor-check-ins.ts): a moment it sets itself to come back
 * to them about something, and then texts first. Listed in its instructions so it can cancel them.
 */
const FOLLOW_UP_TOOL = {
  type: "function",
  function: {
    name: "follow_up_later",
    description:
      "Come back to them about something at a set time, texting first: something left open (\"I will send it after payday\", a decision they will make tomorrow), before a meeting or trip (prep, when to leave) or after it (how it went), checking that something you did for them worked out. Use it whenever a later moment would be the right time to bring something up, the way a person who looks after them remembers; you do not need to ask or announce it. Not for reminders they asked for (schedule_task does those). cancel with the id when it no longer matters.",
    parameters: {
      type: "object",
      properties: {
        when: { type: "string", description: 'On their clock, like "2026-12-19 13:30".' },
        about: { type: "string", description: "What to come back about and why, written to yourself for later: what was said, what to check or offer." },
        cancel: { type: "string", description: "Instead: the id of a follow-up to drop." },
      },
    },
  },
} as const;
/** A conversation of its own for one topic (lib/tensor-chat-channels.ts). */
const CHANNEL_TOOL = {
  type: "function",
  function: {
    name: "make_channel",
    description:
      "Make a bot beside their main chat: a name, a face, and a conversation of its own for one kind of work or one topic. It is you there too, with the same memory. You can from the main chat and from another bot. Only when they asked for one or agreed to your offer. It opens with what you say in opening, so carry over what matters from here.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "What they call it: a person's name, or what it is about in one to four words, in their words." },
        role: { type: "string", description: "What it is there to do and how, from what they said, written to it (\"Keep my invoices in order. Be strict about late payers.\"). Leave out when they only want a topic kept apart." },
        icon: { type: "string", enum: [...CHANNEL_ICONS], description: "The one nearest to what it is about; 💬 when none is." },
        opening: { type: "string", description: "Your first message there, to them: where the topic stands (what they told you here, what was found or decided) and what comes next. Short when there is little to carry over." },
      },
      required: ["name", "icon", "opening"],
    },
  },
} as const;
const NAME_TOOLS = [RENAME_TOOL, THEIR_NAME_TOOL, ADAPT_TOOL, WATCH_EMAIL_TOOL, HOME_PANEL_TOOL, FOLLOW_UP_TOOL];
/**
 * A reaction on their message, the way a person reacts in a chat (9370, lib/tensor-chats.ts). It
 * shows on their message; it can be the whole answer when nothing needs saying.
 */
const REACT_TOOL = {
  type: "function",
  function: {
    name: "react",
    description:
      "React to their latest message with an emoji, the way a friend does in a chat: it shows on their message. Use it when a reaction says it better than words or adds warmth: a thanks, a joke that landed, good news, a done deal, a photo. It can be your whole answer when nothing needs saying (\"ok\", \"thanks!\", \"haha\"): then write nothing else. Or react and answer too. Not on every message: as often as a person would, and not the same emoji every time.",
    parameters: {
      type: "object",
      properties: { emoji: { type: "string", enum: [...REACTIONS], description: "One emoji." } },
      required: ["emoji"],
    },
  },
} as const;
/** On WhatsApp: a file of theirs, sent there (lib/tensor-whatsapp-files.ts). */
const SEND_FILE_TOOL = {
  type: "function",
  function: {
    name: "send_file",
    description:
      "Send them a file here on WhatsApp, as a file: a document or spreadsheet you made in this conversation, or one your work on a project made. Use it when they ask for a file, ask where it is, say it did not come, or want it in another format. What you write now with write_document or write_sheet is sent by itself: do not send it again.",
    parameters: {
      type: "object",
      properties: {
        file: { type: "string", description: "Its title, or its name. Leave out for the files your latest work on a project made." },
        format: { type: "string", enum: ["pdf", "docx"], description: "Only for a document: docx (Word) when they want to edit it. Left out, it goes as a PDF, or as Word when it is a Word file of theirs." },
      },
    },
  },
} as const;
/**
 * Texting first, nobody asked (lib/tensor-check-ins.ts): it looks things up to make it specific and
 * may set itself a follow-up, nothing more; an app only to read (checked where use_app runs).
 */
const TEXTING_FIRST_TOOLS = new Set(["connected_apps", "use_app", "search_chats", "read_chat", "web_search", "read_page", "follow_up_later", "send_voice_note"]);
/** Telling them of an event, whose words come from someone else: only what is theirs, read. */
const EVENT_TOOLS = new Set(["connected_apps", "search_chats", "read_chat", "follow_up_later"]);
/** Classic chats with the long work: it builds in place of the proposal cards that sent them to a project. */
const CLASSIC_WORK_TOOLS = [...CLASSIC_APP_TOOLS.filter((tool) => tool.function.name !== "propose_project" && tool.function.name !== "continue_in_project"), PROJECT_WORK_TOOL, BROWSER_TOOL];
// Work and the panel are on a project's own computer (2026-12-19, lib/tensor-move-out.ts), as in classic Tensor.
const TENSOR_TOOLS = [...CHAT_TOOLS, PROJECT_WORK_TOOL, BROWSER_TOOL, COMPUTER_TOOL, JOBS_TOOL, HOME_PANEL_TOOL, ASK_BOT_TOOL, ACTIONS_TOOL, DO_TOOL, BACKGROUND_TOOL, CONNECT_APP_TOOL, APPS_TOOL, USE_APP_TOOL, WRITE_DOCUMENT_TOOL, READ_DOCUMENT_TOOL, WRITE_SHEET_TOOL, READ_SHEET_TOOL];
/** A bot's own conversation: no projects of its own to propose (it has a computer), no bots to make. */
const BOT_TOOLS = [...CHAT_TOOLS.filter((tool) => !["propose_project", "continue_in_project", "make_bot"].includes(tool.function.name)), PROJECT_WORK_TOOL, BROWSER_TOOL, COMPUTER_TOOL, JOBS_TOOL, HOME_PANEL_TOOL, ASK_BOT_TOOL, ACTIONS_TOOL, DO_TOOL, BACKGROUND_TOOL, CONNECT_APP_TOOL, APPS_TOOL, USE_APP_TOOL, WRITE_DOCUMENT_TOOL, READ_DOCUMENT_TOOL, WRITE_SHEET_TOOL, READ_SHEET_TOOL];
/** A scheduled run, with nobody there: nothing that asks them, offers a project, starts research or changes schedules. */
const UNATTENDED = new Set(["ask_questions", "propose_project", "continue_in_project", "deep_research", "make_bot"]);
// Their apps too: a reminder can go out from their own Gmail.
const SCHEDULED_TOOLS = [...TOOLS.filter((tool) => !UNATTENDED.has(tool.function.name)), APPS_TOOL, USE_APP_TOOL, WRITE_DOCUMENT_TOOL, READ_DOCUMENT_TOOL, WRITE_SHEET_TOOL, READ_SHEET_TOOL];

export const maxDuration = 300;

type Context = { params: Promise<{ chatId: string }> };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

/** Stop: ends the answer being written in this conversation, where it is (it is kept so far). */
export async function DELETE(request: NextRequest, context: Context) {
  const session = await authenticateTensorDataRequest(request.headers.get("authorization"));
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const chat = await readPlainChat(session.admin, session.user.id, (await context.params).chatId).catch(() => null);
  if (!chat) return json({ error: "That chat does not exist." }, 404);
  return json({ stopped: stopTurns(chat.id) });
}

/**
 * Sends a message in a plain chat and streams the answer.
 *
 * The answer is one model call through Tensor's own inference route, so the plan's model rules and
 * its billing apply exactly as they do to the app. The call runs inside a chat turn: reserved
 * before, finished after, billed by its cost against the month's ceiling and not as a task.
 *
 * The response is newline-delimited JSON: `{type:"message"}` (the person's message, as saved),
 * then `{type:"delta", text}` as the answer arrives, then `{type:"done", message}`, or
 * `{type:"error", code, error}`. The answer is saved as far as it got, even when the reader leaves.
 */
export async function POST(request: NextRequest, context: Context) {
  // How long each part of an answer takes, logged once it ends: no words, only milliseconds.
  const began = Date.now();
  const timing: { reads?: number; context?: number; ready?: number; firstThought?: number; firstText?: number; rounds: number[] } = { rounds: [] };
  const authorization = request.headers.get("authorization");
  // A scheduled task's turn (lib/tensor-schedules.ts), run inside this server as the person who set it up.
  const cloudConfig = authorization?.startsWith("Bearer tsr_") || authorization?.startsWith("Bearer tch_") || authorization?.startsWith("Bearer tgp_") || authorization?.startsWith("Bearer tbg_") || authorization?.startsWith("Bearer tci_") ? readTensorCloudConfig() : null;
  const scheduledRun = cloudConfig ? verifyScheduleToken(authorization, cloudConfig.taskTokenSecret) : null;
  // A message from one of a bot's channels (its owner on WhatsApp, lib/tensor-bot-channels.ts), run inside this server.
  const channelRun = cloudConfig && !scheduledRun ? verifyChannelToken(authorization, cloudConfig.taskTokenSecret) : null;
  // One bot's turn in a group of bots (lib/tensor-bot-groups.ts), run inside this server as its owner.
  const groupRun = cloudConfig && !scheduledRun && !channelRun ? verifyGroupToken(authorization, cloudConfig.taskTokenSecret) : null;
  // A bot's work in the background (lib/tensor-bot-jobs.ts startBackground): a turn of its own.
  const backgroundRun = cloudConfig && !scheduledRun && !channelRun && !groupRun ? verifyBackgroundToken(authorization, cloudConfig.taskTokenSecret) : null;
  // Tensor texting first (lib/tensor-check-ins.ts): in their one chat, as them, in the morning or after a quiet while.
  const checkInRun = cloudConfig && !scheduledRun && !channelRun && !groupRun && !backgroundRun ? verifyCheckInToken(authorization, cloudConfig.taskTokenSecret) : null;
  /** Their one chat's hello, written before they first open it (lib/tensor-check-ins.ts helloWaiting). */
  const helloRun = checkInRun?.kind === "hello";
  /** Which of its texts this is, when Tensor texts first. */
  const textKind = checkInRun && checkInRun.kind !== "hello" ? checkInRun.kind : null;
  const serverRun = scheduledRun ?? channelRun ?? groupRun ?? backgroundRun ?? checkInRun;
  /** Where they wrote it, kept with the message: WhatsApp, or the kind of device. */
  const wroteFrom = channelRun?.channel ?? (serverRun ? null : deviceKind(request.headers));
  const session = serverRun
    ? { admin: createAdminClient(), user: { id: serverRun.userId } }
    : await authenticateTensorDataRequest(authorization);
  if (!session || !authorization) return json({ error: "Your Cencori session is invalid." }, 401);

  let text = "";
  /** Pictures sent with the message (pasted or dropped), as data URLs: seen by the model this turn. */
  let images: string[] = [];
  /** The model that answers: the one they chose, or the chat's own. */
  let model: string = CHAT_MODEL;
  /** One picked in the composer of a page from before the setting. */
  let pickedModel: string | null = null;
  /** Their clock, as their browser says (for schedules and the time); Lagos when it does not. */
  let timeZone = safeTimeZone(null);
  let toldTimeZone = false;
  /** Tensor saying hello first, in a conversation with them that has nothing in it yet (the bots layout). */
  let greeting = false;
  /** An app they just connected from a bot's Connect card: the bot carries on with what it waited for. */
  let connectedApp = "";
  /** A project they just made or brought in, open beside their one chat: Tensor speaks first about it. */
  let arrival: { projectId: string; how: "new" | "github" | "code" } | null = null;
  /** The project open beside the chat (classic Tensor's panel): which, on what view, which file. */
  let besideProject: { projectId: string; view: "preview" | "code"; file: string | null } | null = null;
  /**
   * What they sent while it was still answering, in order, sent once that answer was done: kept
   * after it, then answered together (or each in turn) in one answer.
   */
  let more: string[] = [];
  /** Sent while it was answering: kept now, where it was sent, and answered once that answer is done. */
  let hold = false;
  /** Their messages kept while it answered (`hold`), answered now; no new message of theirs. */
  let followIds: string[] = [];
  /** Files sent with the message, named by the keys their upload returned (lib/tensor-chat-files.ts). */
  let fileRefs: unknown[] = [];
  /** Pictures already kept and looked at as they were attached, by key (lib/tensor-seen-pictures.ts). */
  let pictureRefs: unknown[] = [];
  /** What those messages said: what this turn is learned from, not the note about them. */
  let heldTexts: string[] = [];
  /** The shop cards their app can draw (lib/tensor-shop-cards.ts); none, and Tensor says it in words. */
  let shopCards: ShopCard[] = [];
  /** Whether their app shows an answer in stretches, with what they sent meanwhile between them (`split`). */
  let splits = false;
  /** Whether questions asked in a card are seen: phone apps from before it drew nothing. */
  let seesQuestions = true;
  /** The app they write from shows channels and opens them (lib/tensor-chat-channels.ts): older ones do not. */
  let seesChannels = false;
  /** On WhatsApp, a reply to one earlier message that could not be read (lib/tensor-whatsapp-replies.ts). */
  let lostReply = false;
  /** On WhatsApp, whether files can go back with the answer (lib/tensor-bot-channels.ts). */
  let takesFiles = false;
  /** On WhatsApp, how many of the things they sent with this could not be opened. */
  let missed = 0;
  /** Their messages this request kept itself (each of `more`): this answer has seen them already. */
  const keptNow: string[] = [];
  /** They said this message aloud rather than typing it. */
  let talked = false;
  /** The voice note this message is (lib/tensor-said-notes.ts): its words are the content. */
  let spoken: SaidNote | null = null;
  try {
    const body = (await request.json()) as { content?: unknown; images?: unknown; pictures?: unknown; files?: unknown; model?: unknown; timeZone?: unknown; greeting?: unknown; connected?: unknown; more?: unknown; hold?: unknown; follow?: unknown; panel?: unknown; arrived?: unknown; cards?: unknown; splits?: unknown; lostReply?: unknown; takesFiles?: unknown; missed?: unknown; talked?: unknown; voice?: unknown };
    missed = channelRun && typeof body.missed === "number" ? body.missed : 0;
    lostReply = Boolean(channelRun) && body.lostReply === true;
    takesFiles = Boolean(channelRun) && body.takesFiles === true;
    if (!serverRun) shopCards = readShopCards(body.cards);
    if (!serverRun) seesChannels = Array.isArray(body.cards) && body.cards.includes("make_channel");
    splits = !serverRun && body.splits === true;
    if (!serverRun && onPhoneApp(request.headers)) seesQuestions = Array.isArray(body.cards) && body.cards.includes("ask_questions");
    if (Array.isArray(body.files) && (!serverRun || channelRun)) fileRefs = body.files.slice(0, CHAT_FILES_MAX);
    if (Array.isArray(body.pictures) && !serverRun) pictureRefs = body.pictures;
    hold = body.hold === true && !serverRun;
    spoken = serverRun ? null : readSaid(body.voice);
    talked = (body.talked === true && !serverRun) || Boolean(spoken);
    if (Array.isArray(body.follow) && !serverRun) followIds = body.follow.filter((one): one is string => typeof one === "string" && isUuid(one)).slice(0, 10);
    if (Array.isArray(body.more) && !serverRun) {
      more = body.more
        .filter((one): one is string => typeof one === "string")
        .map((one) => one.trim())
        .filter((one) => one.length > 0 && one.length <= PLAIN_CHAT_MESSAGE_MAX)
        .slice(0, 10);
    }
    text = typeof body.content === "string" ? body.content.trim() : "";
    greeting = (body.greeting === true && !serverRun) || Boolean(checkInRun);
    if (typeof body.connected === "string" && !serverRun) connectedApp = body.connected.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 60);
    const arrived = body.arrived as { projectId?: unknown; how?: unknown } | null | undefined;
    if (arrived && !serverRun && typeof arrived.projectId === "string" && isUuid(arrived.projectId)) {
      arrival = { projectId: arrived.projectId, how: arrived.how === "github" || arrived.how === "code" ? arrived.how : "new" };
    }
    const panel = body.panel as { projectId?: unknown; view?: unknown; file?: unknown } | null | undefined;
    if (panel && !serverRun && typeof panel.projectId === "string" && isUuid(panel.projectId)) {
      besideProject = {
        projectId: panel.projectId,
        view: panel.view === "code" ? "code" : "preview",
        file: typeof panel.file === "string" && panel.file.trim() ? panel.file.trim().replace(/[\r\n]/g, " ").slice(0, 300) : null,
      };
    }
    if (typeof body.timeZone === "string" && body.timeZone.length < 64) {
      timeZone = safeTimeZone(body.timeZone);
      toldTimeZone = timeZone === body.timeZone;
    }
    pickedModel = tensorModel(body.model)?.id ?? null;
    // Apps from before pictures were made ready in the composer (and WhatsApp) send them whole.
    const sent = Array.isArray(body.images) ? body.images : [];
    images = sent.filter((image): image is string => typeof image === "string" && IMAGE_DATA_URL.test(image));
    if (!serverRun && images.length !== sent.length) return json({ error: "That kind of picture can't be read. Send a PNG, JPEG, GIF or WebP." }, 415);
  } catch {
    return json({ error: "That request is invalid." }, 400);
  }
  if (images.length + pictureRefs.length > MAX_IMAGES) return json({ error: `Send at most ${MAX_IMAGES} images with a message.` }, 413);
  if (images.some((image) => image.length > MAX_IMAGE_CHARS)) return json({ error: "One of the images is too large. Keep each under 5 MB." }, 413);
  // A scheduled run's words are its task, read once its schedule is.
  if (scheduledRun) text = "(scheduled)";
  // A group turn answers what is already in the group's conversation: nothing new is said by them.
  if (groupRun) text = "(group)";
  if (backgroundRun) text = "(background)";
  if (greeting) {
    text = GREETING_NOTE;
    images = [];
    fileRefs = [];
    pictureRefs = [];
  }
  if (connectedApp || arrival) {
    // An arrival's words come once its project is known (below).
    text = connectedApp ? connectedNote(connectedApp) : "(arrived)";
    images = [];
    fileRefs = [];
    pictureRefs = [];
  }
  // Its words are what they sent meanwhile, said to it in a note; each message is kept as theirs.
  // Its words come once the chat is read: the messages it is to answer.
  if (followIds.length) {
    text = "(follow)";
    images = [];
    fileRefs = [];
    pictureRefs = [];
  }
  if (more.length) {
    text = followNote(more);
    images = [];
    fileRefs = [];
    pictureRefs = [];
  }
  // A picture alone is a message too.
  const pictureCount = images.length + pictureRefs.length;
  if (!text && pictureCount) text = pictureCount === 1 ? "(Sent an image.)" : `(Sent ${pictureCount} images.)`;
  // A file alone too.
  if (!text && fileRefs.length) text = fileRefs.length === 1 ? "(Sent a file.)" : `(Sent ${fileRefs.length} files.)`;
  if (!text) return json({ error: "Write a message first." }, 400);
  if (text.length > PLAIN_CHAT_MESSAGE_MAX) {
    return json({ error: "That message is too long to send." }, 413);
  }

  const { admin, user } = session;
  const chat = await readPlainChat(admin, user.id, (await context.params).chatId).catch(() => null);
  if (!chat) return json({ error: "That chat does not exist." }, 404);
  if (channelRun && channelRun.chatId !== chat.id) return json({ error: "That chat does not exist." }, 404);
  if (groupRun && groupRun.chatId !== chat.id) return json({ error: "That chat does not exist." }, 404);
  if (backgroundRun && backgroundRun.chatId !== chat.id) return json({ error: "That chat does not exist." }, 404);
  if (checkInRun && checkInRun.chatId !== chat.id) return json({ error: "That chat does not exist." }, 404);
  // Whether the account is on the bots layout: a turn run inside this server knows only its id.
  const onBots = serverRun ? await botsPreviewFor(user.id) : botsPreview(user);
  // The bot whose conversation this is (the bots layout): Tensor, or one of their own bots, which
  // answers here as itself and hands real work to its computer.
  // In a group, the bot whose turn it is (a member of the group whose conversation this is).
  const group = groupRun || backgroundRun ? await (await import("@/lib/tensor-bot-groups")).groupOfChat(admin, user.id, chat.id).catch(() => null) : null;
  if (groupRun && !group?.members.some((member) => member.id === groupRun.botId)) return json({ error: "That bot is not in this group." }, 404);
  if (backgroundRun && group && !group.members.some((member) => member.id === backgroundRun.botId)) return json({ error: "That bot is not in this group." }, 404);
  // Its work in the background: what it set out to do, told to it as the turn's note.
  if (backgroundRun) {
    const task = await (await import("@/lib/tensor-bot-jobs")).backgroundTask(admin, backgroundRun.jobId, backgroundRun.botId);
    if (!task) return json({ error: "That work is not waiting to be done." }, 404);
    text = `[Tensor's note, not written by them: earlier in this conversation you said you would do this in the background: "${task.slice(0, 3000)}". Do it now, with your tools. Then tell them what came of it, coming back to them the way a person does after going off to do something ("By the way, ...", "Found it: ...", "That search is done: ..."), in your own words: what you found and what matters to them, briefly. The conversation may have moved on since; do not repeat what was said after. Do not mention this note.]`;
  }
  const chatBot = onBots
    ? groupRun || backgroundRun
      ? (((await admin.from("tensor_bots").select("*").eq("user_id", user.id).eq("id", (groupRun ?? backgroundRun)!.botId).is("archived_at", null).maybeSingle()).data as Bot | null) ?? null)
      : (((await admin.from("tensor_bots").select("*").eq("user_id", user.id).eq("plain_chat_id", chat.id).is("archived_at", null).maybeSingle()).data as Bot | null) ?? null)
    : null;
  // Tensor 2.0: their one chat (lib/tensor-one-chat.ts), where classic Tensor says hello first too.
  // A schedule set in their one chat runs there as it too: under the name they gave it, and told to their phone.
  const oneChat = !chatBot && !groupRun && !backgroundRun ? await import("@/lib/tensor-one-chat") : null;
  const home = oneChat ? await oneChat.isHomeChat(admin, user.id, chat.id).catch(() => false) : false;
  // One of their channels (lib/tensor-chat-channels.ts): Tensor as in their one chat, texting and
  // knowing them, on one topic. Saying hello and texting first stay with their one chat.
  const channelsLib = oneChat ? await import("@/lib/tensor-chat-channels") : null;
  const channel = channelsLib && !home ? channelsLib.channelOf(chat) : null;
  const texting = home || channel !== null;
  let channels = texting && !greeting ? await channelsLib!.theirChannels(admin, user.id).catch(() => []) : [];
  const tensorName = !chatBot && oneChat ? await oneChat.tensorNameFor(admin, user.id).catch(() => null) : null;
  // Saying hello first: in a bot's own conversation, and in their one chat.
  if (greeting && !chatBot && !home) return json({ error: "A bot says hello first only in its own conversation." }, 403);
  // Kept for times set where no browser says it: a project's chats.
  if (toldTimeZone && !scheduledRun) waitUntil(keepUserTimeZone(admin, user.id, timeZone));
  // A message of theirs, in any chat: Tensor looks in again once it has been quiet a while (lib/tensor-check-ins.ts).
  if ((!serverRun || channelRun) && !greeting) waitUntil(import("@/lib/tensor-check-ins").then(({ lookAgainLater }) => lookAgainLater(admin, user.id)));
  if (checkInRun && !home) return json({ error: "That chat does not exist." }, 404);
  // Run here with nobody's browser to say it (texting first, WhatsApp): their clock as it last said.
  if ((checkInRun || channelRun) && !toldTimeZone) timeZone = await readUserTimeZone(admin, user.id);
  let schedule: ScheduleRow | null = null;
  if (scheduledRun) {
    schedule = scheduledRun.chatId === chat.id ? await readSchedule(admin, scheduledRun.scheduleId).catch(() => null) : null;
    if (!schedule || schedule.user_id !== user.id || schedule.chat_id !== chat.id || schedule.status === "paused") {
      return json({ error: "That schedule is not running." }, 404);
    }
    text = scheduledPrompt(schedule, new Date(), await wroteLately(admin, user.id).catch(() => []));
    timeZone = schedule.time_zone;
    images = [];
    fileRefs = [];
    pictureRefs = [];
  }

  // Their files, as kept when each was sent: only this conversation's own, with their words.
  const files = fileRefs.length ? await readChatFiles(chat.id, fileRefs) : [];
  if (fileRefs.length && !files.length) return json({ error: "The files sent with this message could not be found. Attach them again." }, 404);

  // Their pictures, as kept and looked at when each was attached.
  const pictures = pictureRefs.length ? await readSeenPictures(user.id, pictureRefs) : [];
  if (!pictures) return json({ error: "A picture sent with this message could not be found. Attach it again." }, 404);

  // Sent while it was answering: kept now, where it was sent (after their last message, before the
  // answer being written), and answered when that answer is done (`follow`).
  if (hold && !scheduledRun && !greeting && !connectedApp && !arrival && !more.length && !followIds.length) {
    // Kept without a turn, so not billed: never more than a person could type in a minute.
    const { count } = await admin
      .from("tensor_chat_messages")
      .select("id", { count: "exact", head: true })
      .eq("chat_id", chat.id)
      .eq("role", "user")
      .gte("created_at", new Date(Date.now() - 60_000).toISOString());
    if ((count ?? 0) >= 20) return json({ error: "That is a lot at once. Give it a moment." }, 429);
    try {
      const { keepChatImages } = await import("@/lib/tensor-chat-images");
      const kept = await addPlainMessage(admin, { chatId: chat.id, userId: user.id, role: "user", content: text, images: [...pictures.map((one) => one.url), ...(await keepChatImages(chat.id, images))], files, via: wroteFrom, voice: spoken });
      noteArrived(chat.id);
      await updatePlainChat(admin, chat.id, { touch: true });
      return json({ held: true, message: plainMessageJson(kept) });
    } catch (error) {
      console.error("[Tensor Chats] Keeping a message sent mid-answer failed", error);
      return json({ error: "Tensor could not save your message." }, 503);
    }
  }
  if (followIds.length) {
    const { data: came } = await admin.from("tensor_chat_messages").select("id, content").eq("chat_id", chat.id).eq("role", "user").in("id", followIds);
    const said = ((came ?? []) as Array<{ id: string; content: string }>).sort((a, b) => followIds.indexOf(a.id) - followIds.indexOf(b.id));
    if (!said.length) return json({ error: "Those messages are not here." }, 404);
    heldTexts = said.map((one) => one.content);
    const { data: newest } = await admin.from("tensor_chat_messages").select("id").eq("chat_id", chat.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
    text = said.length === 1 && (newest as { id: string } | null)?.id === said[0]!.id ? cutOffNote(heldTexts[0]!) : heldNote(heldTexts);
  }

  // What they chose to be answered with, in what they scheduled too: the same Tensor all day. What
  // Tensor does by itself (a hello, texting first) stays on Maximo.
  const chosenModel = greeting ? null : (pickedModel ?? (await readChosenModel(admin, user.id).catch(() => null)));
  if (chosenModel) model = chosenModel;

  // The turn first: a message that cannot be answered is not kept.
  // The answer's turn. What it may spend is the period's allowance and their credits, nothing
  // else (database/brimble/7800): it goes on until they are spent.
  const turnKey = randomUUID();
  const { data: reservation, error: reserveError } = await admin.rpc("basecode_reserve_turn", {
    p_user_id: user.id,
    p_client_turn_key: turnKey,
    p_model: model,
    p_kind: "chat",
  });
  if (reserveError) {
    console.error("[Tensor Chats] Reserving a chat turn failed", reserveError);
    return json({ error: "Tensor could not reserve usage for this message.", code: "usage_unavailable" }, 503);
  }
  const reserved = reservation as { allowed?: boolean; reason?: string; reset_at?: string | null; model_policy?: string; percentage_used?: number } | null;
  if (!reserved?.allowed) {
    const back = comesBack(reserved?.reset_at);
    return json(
      {
        error: reserved?.reason === "trial_limit"
          ? "You have used the trial's allowance. Choose a plan to keep going."
          : `You have used your allowance for now. Add credits to keep going${back ? `, or it comes back ${back}` : ""}.`,
        code: reserved?.reason ?? "usage_limit",
        resetAt: reserved?.reset_at ?? null,
      },
      429,
    );
  }
  // Chosen on a plan that has since ended: Maximo again, until one that includes choosing.
  const answering = modelFor(chosenModel, reserved.model_policy);
  model = answering.id;
  const entitlement = gatewayEntitlementFrom(reserved);
  if (entitlement) await setCachedTensorAccess(user.id, entitlement);

  // Once: the turn is let go before the page hears the answer is done, so a message it then sends
  // (what was held mid-answer) is not refused as another answer still being written.
  let turnFinished = false;
  const finish = async () => {
    if (turnFinished) return;
    turnFinished = true;
    const { error } = await admin.rpc("basecode_finish_turn", {
      p_user_id: user.id,
      p_client_turn_key: turnKey,
      p_runtime_turn_id: null,
    });
    if (error) console.error("[Tensor Chats] Finishing a chat turn failed", error);
    await invalidateTensorAccess(user.id);
  };

  let history: Awaited<ReturnType<typeof readPlainMessages>>;
  /** Their message as kept; a scheduled run's task is not kept as one (the answer says what ran). */
  let saved: Awaited<ReturnType<typeof addPlainMessage>> | null = null;
  let projects: ProjectSummary[];
  let traces: Map<string, TracePart[]>;
  let schedules: Awaited<ReturnType<typeof listSchedules>> = [];
  /** Tensor speaking first on a later day or after a quiet while, kept once said (lib/tensor-check-ins.ts). */
  let checkingIn = false;
  /** Telling them something that happened: words from someone else are in its note, so it only reads. */
  let eventTurn = false;
  /** Holding the right to speak first (one check-in at a time), since when, and what it meant to bring up. */
  let holdingCheckIn = false;
  /** The first hello in their one chat: its own short instructions, and nothing else to read or weigh. */
  let firstHello: string | null = null;
  let checkInSince = "";
  let checkInAbout = "";
  /** What this check-in shows them Tensor can do, kept once it is said. */
  let lessonTopic: string | null = null;
  /** Whether this turn may send a voice note, and whether that would be one they did not ask for. */
  let voiceNotes: "asked" | "unasked" | null = null;
  /** The morning text always goes: a voice note there only ever follows it. */
  let voiceAfterText = false;
  /** What a check-in looks up in memory: what they last talked about, never the note it reads. */
  let recall: string | null = null;
  try {
    [history, projects, traces, schedules] = await Promise.all([
      readPlainMessages(admin, chat.id),
      readProjects(admin, user.id),
      // Best effort: without them the model still has the conversation's words.
      readTraces(admin, chat.id).catch(() => new Map<string, TracePart[]>()),
      listSchedules(admin, user.id).catch((error: unknown) => {
        console.error("[Tensor Chats] Reading schedules failed", error);
        return [];
      }),
    ]);
    // Their one chat on a new day: Tensor checks in, once, when nothing has been said yet today.
    // Or, texting first after a quiet while: only while it is still quiet (they may have just written).
    const checkIn =
      greeting &&
      !helloRun &&
      home &&
      oneChat !== null &&
      // Someone who has only used ordinary chats hears from Tensor here first.
      (history.length > 0 || Boolean(checkInRun)) &&
      (!history.length
        ? true
        : checkInRun?.kind === "later" || checkInRun?.kind === "learn"
        ? Date.now() - Date.parse(history.at(-1)!.created_at) > 2 * 60 * 60_000
        : checkInRun?.kind === "follow_up" || checkInRun?.kind === "morning"
          ? Date.now() - Date.parse(history.at(-1)!.created_at) > 3 * 60_000
          : oneChat.checkInDue(history.at(-1)?.created_at, new Date(), timeZone));
    checkingIn = checkIn;
    if ((greeting && history.length > 0 && !checkIn) || (textKind && !checkIn)) {
      await finish();
      return json({ error: "This conversation has already started.", code: "started" }, 409);
    }
    // Their one chat's hello: meeting them, or welcoming them back to Tensor in one place.
    if (greeting && home && oneChat) {
      const known = await oneChat.whoTheyAre(admin, user, chat.id, projects);
      if (checkIn) {
        // What they have used it for and what it said lately, so it builds on them and never repeats.
        // Which of its texts they answered, its open loops, and when they are usually about, too.
        const lookIn = await import("@/lib/tensor-check-ins");
        const [explored, recent, loops, rhythm, followUp, lesson, elsewhere] = await Promise.all([
          lookIn.explored(admin, user.id).catch(() => []),
          lookIn.recentCheckIns(admin, user.id, chat.id).catch(() => []),
          lookIn.pendingFollowUps(admin, user.id).catch(() => []),
          lookIn.rhythm(admin, user.id, timeZone).catch(() => null),
          checkInRun?.kind === "follow_up" ? lookIn.readFollowUp(admin, checkInRun.followUp!).catch(() => null) : Promise.resolve(null),
          checkInRun?.kind === "learn" ? lookIn.lessonFor(admin, user.id) : Promise.resolve(null),
          lookIn.elsewhereLines(admin, user.id, chat.id, timeZone).catch(() => ""),
        ]);
        const mode = checkInRun?.kind === "learn" && !lesson ? "later" : (textKind ?? "opened");
        const voice = await import("@/lib/tensor-voice-notes");
        // Texting first only: not when they are in the chat already, nor for something that happened,
        // whose words are someone else's, nor for what it can do, which is information.
        const speakable = (mode === "morning" || mode === "later" || (mode === "follow_up" && followUp?.kind !== "event")) && history.length > 0;
        if (speakable && (await voice.voiceNotesFor(admin, user.id, timeZone).catch(() => null))?.unasked) voiceNotes = "unasked";
        voiceAfterText = mode === "morning";
        recall = lookIn.recallFor(history, followUp?.about);
        lessonTopic = lesson?.topic ?? null;
        if (checkInRun?.kind === "follow_up" && (!followUp || followUp.user_id !== user.id || followUp.chat_id !== chat.id)) {
          await finish();
          return json({ error: "That follow-up is not here." }, 404);
        }
        eventTurn = followUp?.kind === "event";
        // One at a time: whichever check-in comes second stands down (opening the chat while the
        // morning text is being written gets that text, live, not a second one).
        if (!(await lookIn.claimCheckIn(admin, user.id))) {
          await finish();
          return json({ error: "This conversation has already started.", code: "started" }, 409);
        }
        holdingCheckIn = true;
        checkInSince = new Date().toISOString();
        checkInAbout = followUp?.about ?? "";
        text = oneChat.dailyCheckInNote(known, new Date(), timeZone, {
          // Nothing left to show them: an ordinary word later in the day.
          mode,
          lastSaid: lookIn.lastSaidLines(history, timeZone),
          elsewhere,
          ...(voiceNotes && (mode === "morning" || mode === "later" || mode === "follow_up") ? { voice: voice.voiceNoteLine(mode) } : {}),
          lesson,
          firstHere: !history.length,
          explored,
          recent,
          openLoops: lookIn.followUpLines(loops, timeZone),
          rhythm: rhythm ? lookIn.rhythmLine(rhythm) : "",
          ...(followUp ? { about: { kind: followUp.kind, text: followUp.about, setAt: followUp.created_at } } : {}),
        });
      } else {
        // One hello: the page opening while it is being written waits for that one.
        const lookIn = await import("@/lib/tensor-check-ins");
        const claimed = await lookIn.claimCheckIn(admin, user.id);
        if (claimed) holdingCheckIn = true;
        // Looked at again now that it is ours: one may have been said since the chat was read.
        if (!claimed || !(await lookIn.isEmptyChat(admin, chat.id))) {
          if (claimed) await lookIn.releaseCheckIn(admin, user.id);
          await finish();
          return json({ error: "This conversation has already started.", code: "started" }, 409);
        }
        checkInSince = new Date().toISOString();
        text = oneChat.homeGreetingNote(known, new Date(), helloRun);
        firstHello = oneChat.helloInstructions(known);
      }
    }
    if (followIds.length) {
      // Their messages are kept already, where they sent them.
      await updatePlainChat(admin, chat.id, { touch: true });
    } else if (more.length && !schedule && !groupRun && !backgroundRun) {
      // What they sent meanwhile, each kept as theirs, in order, after the answer it came during.
      for (const one of more) {
        saved = await addPlainMessage(admin, { chatId: chat.id, userId: user.id, role: "user", content: one, via: wroteFrom });
        keptNow.push(saved.id);
      }
      await updatePlainChat(admin, chat.id, { touch: true });
    } else if (!schedule && !greeting && !connectedApp && !arrival && !groupRun && !backgroundRun) {
      // Their pictures kept too, so one can go into a project (lib/tensor-chat-images.ts).
      const { keepChatImages } = await import("@/lib/tensor-chat-images");
      saved = await addPlainMessage(admin, { chatId: chat.id, userId: user.id, role: "user", content: text, images: [...pictures.map((one) => one.url), ...(await keepChatImages(chat.id, images))], files, via: wroteFrom, voice: spoken });
      await updatePlainChat(admin, chat.id, history.length === 0 && !chat.title ? { title: titleFromMessage(text) } : { touch: true });
    } else {
      // A scheduled run brings its chat to the top of their list, as a message from them would.
      await updatePlainChat(admin, chat.id, { touch: true });
    }
  } catch (error) {
    console.error("[Tensor Chats] Saving a message failed", error);
    await finish();
    if (holdingCheckIn) waitUntil(import("@/lib/tensor-check-ins").then(({ releaseCheckIn }) => releaseCheckIn(admin, user.id)));
    return json({ error: "Tensor could not save your message." }, 503);
  }

  // In conversation, in the app: when they ask for one, or spoke themselves. WhatsApp takes words only.
  if (texting && oneChat && !greeting && !serverRun && !connectedApp && !arrival && !group) voiceNotes = "asked";

  const upstreamAbort = new AbortController();
  const origin = new URL(request.url).origin;
  // Work already in the background does not start more of it, nor ask them questions in a card;
  // nor does WhatsApp or an older phone app, where no card is seen (questions are asked in the text there).
  const toolsFor = <T extends { function: { name: string } }>(tools: readonly T[]): T[] =>
    backgroundRun
      ? tools.filter((tool) => tool.function.name !== "in_background" && tool.function.name !== "ask_questions")
      : channelRun || !seesQuestions
        ? tools.filter((tool) => tool.function.name !== "ask_questions")
        : [...tools];
  /** Files made in this turn go to them on WhatsApp, under its words: settled once where it goes is read. */
  let filesGo = takesFiles;
  /** The tools this turn has; what Tensor knows it can do is read from the same list. */
  /** Every tool this conversation has: what Tensor knows it can do, even in a turn that may use fewer. */
  const allTurnTools = () =>
    toolsFor<(typeof TENSOR_TOOLS)[number] | typeof LINK_WHATSAPP_TOOL | typeof PROJECT_WORK_TOOL | typeof MAC_WORK_TOOL | typeof BROWSER_TOOL | typeof CHANNEL_TOOL | (typeof NAME_TOOLS)[number] | typeof VOICE_NOTE_TOOL | typeof REACT_TOOL | typeof CHOOSE_MODEL_TOOL | typeof SEND_FILE_TOOL | (typeof SHOP_CARD_TOOLS)[number]>([
      ...(schedule ? SCHEDULED_TOOLS : chatBot?.kind === "bot" ? BOT_TOOLS : chatBot ? TENSOR_TOOLS : chatWork ? CLASSIC_WORK_TOOLS : bots ? CHAT_APP_TOOLS : CLASSIC_APP_TOOLS),
      // Their one chat: its name and theirs, set here.
      ...(texting && !schedule ? [...NAME_TOOLS, ...(seesChannels ? [CHANNEL_TOOL] : [])] : []),
      ...(macReach ? [MAC_WORK_TOOL] : []),
      ...(voiceNotes ? [VOICE_NOTE_TOOL] : []),
      ...(filesGo ? [SEND_FILE_TOOL] : []),
      ...(!schedule && !groupRun ? [CHOOSE_MODEL_TOOL] : []),
      ...(schedule || groupRun || greeting ? [] : SHOP_CARD_TOOLS.filter((tool) => shopCards.includes(tool.function.name))),
      // A message of theirs to react to, in a conversation that texts (their one chat, a bot's).
      ...((texting || chatBot) && reactTarget() ? [REACT_TOOL] : []),
    ]);
  /** The message of theirs this answer answers: what a reaction goes on. */
  function reactTarget(): string | null {
    if (schedule || checkInRun || groupRun || backgroundRun || greeting || connectedApp || arrival) return null;
    return saved?.id ?? keptNow.at(-1) ?? followIds.at(-1) ?? null;
  }
  /** Whether this turn may use a tool: all of them, but texting first only reads (and sets follow-ups). */
  const mayUse = (name: string) => !checkInRun || (eventTurn ? EVENT_TOOLS : TEXTING_FIRST_TOOLS).has(name);
  /** The chat is about looking after their own WhatsApp: the link to text Tensor is left out (settleOwnWhatsApp). */
  let ownInbox = false;
  const turnTools = () => allTurnTools().filter((tool) => mayUse(tool.function.name) && !(ownInbox && tool.function.name === "link_whatsapp"));
  /** One model call: the conversation so far, with the search tool while searches remain. */
  const callModel = async (messages: ChatMessage[], withTools: boolean, force?: string): Promise<Response | null> => {
    const pictured = messages.some((one) => Array.isArray(one.content) && one.content.some((part) => part.type === "image_url"));
    const using = answering.textOnly && pictured ? CHAT_MODEL : model;
    const response = await callWith(using, messages, withTools, force);
    if (using === CHAT_MODEL || response?.ok || upstreamAbort.signal.aborted) return response;
    // The model they chose cannot answer just now: Maximo does, for the rest of this answer, unless
    // it was their allowance that refused it.
    const refused = response ? ((await response.clone().json().catch(() => null)) as { code?: unknown } | null) : null;
    if (response?.status === 402 || (typeof refused?.code === "string" && (ALLOWANCE_SPENT.has(refused.code) || refused.code.startsWith("basecode_")))) return response;
    console.error("[Tensor Chats] Their chosen model did not answer; Maximo does", { model: using, status: response?.status ?? null, code: refused?.code ?? null });
    model = CHAT_MODEL;
    return callWith(CHAT_MODEL, messages, withTools, force);
  };
  const callWith = (using: string, messages: ChatMessage[], withTools: boolean, force?: string) =>
    inference(
      new NextRequest(`${origin}/api/tensor/inference/v1/chat/completions`, {
        method: "POST",
        // The turn the call is part of: its cost is checked and kept on this turn, not another
        // running beside it (database/brimble/7000_tensor_usage_by_turn.sql).
        headers: { authorization, "content-type": "application/json", [TENSOR_TURN_HEADER]: turnKey },
        body: JSON.stringify({
          model: using,
          stream: true,
          max_tokens: tensorModel(using)?.maxTokens ?? (using === DEFAULT_TENSOR_MODEL ? ANSWER_MAX_TOKENS : OTHER_MAX_TOKENS),
          // A hello and the first words between them need no long thinking, and waiting is all they see of it.
          ...((firstHello || justMet) && using === CHAT_MODEL ? { reasoning_effort: "low" } : {}),
          messages,
          ...(withTools ? { tools: turnTools(), tool_choice: force ? { type: "function", function: { name: force } } : "auto" } : {}),
        }),
        signal: upstreamAbort.signal,
      }),
      { params: Promise.resolve({ path: ["chat", "completions"] }) },
    ).catch((error: unknown) => {
      console.error("[Tensor Chats] The model call failed", error);
      return null;
    });

  // What Tensor remembers about the person, for this message; and on a chat's first message, their
  // other chats about the same thing. Memory that cannot be read says nothing.
  // Read together, not one after another: none waits on another.
  timing.reads = Date.now() - began;
  // How it is with them in their one chat: what it has learned of how to be, and, while they are new
  // to each other, what they are still finding out.
  const theirTexts = history.filter((one) => one.role === "user").length;
  let met: { name: string | null; tensorName: string | null } | null = null;
  const [manner, meeting, mailLine] =
    texting && oneChat && !schedule && !firstHello
      ? await Promise.all([
          oneChat.mannerFor(admin, user.id).catch(() => null),
          home && theirTexts < 10 && !checkingIn
            ? oneChat
                .whoTheyAre(admin, user, chat.id, projects)
                .then((known) => {
                  met = known;
                  return oneChat.gettingToKnowNote(known, history.find((one) => one.role === "assistant" && one.content)?.content ?? null, theirTexts + 1);
                })
                .catch(() => "")
            : Promise.resolve(""),
          import("@/lib/tensor-mail-alerts").then(({ mailWishLine }) => mailWishLine(admin, user.id)).catch(() => ""),
        ])
      : [null, "", ""];
  // Looking after their own WhatsApp (lib/tensor-own-whatsapp.ts): in any chat that is theirs alone, never a group's.
  const ownWhatsAppNote =
    chatBot?.kind === "bot" || schedule || groupRun || firstHello ? "" : await import("@/lib/tensor-own-whatsapp").then(({ ownWhatsAppLine }) => ownWhatsAppLine(admin, user.id)).catch(() => "");
  const justMet = Boolean(meeting) && text.length < 160 && !images.length && !pictures.length && !files.length;
  const [memory, research, finished, chatWorkRead, docsHere, sheetsHere, chatSummary, whatsAppHere, macs, elsewhere] = await Promise.all([
    firstHello ? Promise.resolve({ context: "", ids: [] as string[] }) : promptContext(admin, {
      userId: user.id,
      taskId: null,
      prompt: recall ?? text,
      // Speaking first, it starts from what matters most about them, as a new chat does.
      first: history.length === 0 || checkingIn,
      // Their one chat and its channels never start again: what matters most about them comes with every message.
      pinned: texting,
      patient: Boolean(checkInRun),
      known: [],
      place: { kind: "plain", chatId: chat.id },
    }).catch(() => ({ context: "", ids: [] as string[] })),
    researchState(admin, user.id, chat.id),
    finishedResearch(admin, chat.id).catch((error: unknown) => {
      console.error("[Tensor Chats] Reading finished research failed", error);
      return [];
    }),
    // Classic Tensor working on projects from the chat itself (lib/tensor-project-work.ts), while it is tried out.
    // Not a bot's conversation: a classic chat, also for someone on the bots preview using the classic dashboard.
    !chatBot && !schedule && !groupRun ? import("@/lib/tensor-project-work").then(({ chatWorkFor }) => chatWorkFor(user.id)).catch(() => false) : Promise.resolve(false),
    // The documents written here, to change one by name (lib/tensor-documents.ts), in every chat.
    import("@/lib/tensor-documents")
      .then((docs) => docs.listDocuments(admin, user.id, { chatId: chat.id, limit: 8 }).then(docs.documentsLine))
      .catch(() => ""),
    // The spreadsheets made here, to change one by name (lib/tensor-sheets.ts), in every chat.
    import("@/lib/tensor-sheets")
      .then((sheets) => sheets.listSpreadsheets(admin, user.id, { chatId: chat.id, limit: 8 }).then(sheets.spreadsheetsLine))
      .catch(() => ""),
    // A long conversation remembers what left its window (lib/tensor-chat-summary.ts). Not in a group's chat.
    group ? Promise.resolve(null) : readChatSummary(admin, chat.id).catch(() => null),
    // Whether their WhatsApp reaches this conversation (lib/tensor-channels.ts).
    group ? Promise.resolve(null) : whatsAppReach(admin, user.id, chat.id).catch(() => null),
    // Their own computers they let Tensor work on (lib/tensor-mac-work.ts): only as they write themselves.
    group || (serverRun && !channelRun) || schedule ? Promise.resolve([]) : listMacs(admin, user.id).catch(() => []),
    // Their main chat and their channels are one Tensor: what was said in the others that bears on
    // this message (lib/tensor-other-conversations.ts). Not where Tensor speaks first.
    texting && !schedule && !greeting && !checkingIn && !group
      ? import("@/lib/tensor-other-conversations")
          .then(({ otherConversations }) => otherConversations(admin, { userId: user.id, here: { id: chat.id, channel }, channels, prompt: text, before: history }))
          .catch(() => "")
      : Promise.resolve(""),
  ]);
  const canLink = !serverRun && !group && canLinkMac(request.headers);
  const macHere = canLink ? (macs.find((mac) => mac.id === macOfRequest(request.headers) && isAwake(mac))?.id ?? null) : null;
  const macReach = reachable(macs, macHere).some((mac) => isAwake(mac));
  timing.context = Date.now() - began;
  // Asked outright for the academic version of research done here, Tensor starts it: the first call
  // must be deep_research. Left to itself, a model has answered such a request by narrating a
  // run and a made-up quota without calling the tool.
  const academicAsk =
    !schedule &&
    ACADEMIC_ASK.test(text) && !/^\s*(what|why)\b/i.test(text) && finished.length > 0 && research.kind !== "running" && research.kind !== "not_included" && research.kind !== "plan_required";
  // Asked how much is used, or to check it again: looked up, never repeated from earlier in the chat.
  const usageAsk = !schedule && !greeting && !group && !academicAsk && asksUsage(text, history.findLast((one) => one.role === "assistant" && one.content)?.content);
  // Only accounts on the bots layout are told of bots and can make them.
  const bots = onBots;
  const chatWork = chatWorkRead;
  // A project that just arrived beside their one chat: Tensor's note about it, by its name.
  if (arrival) {
    const arrived = texting ? projects.find((project) => project.id === arrival!.projectId) : undefined;
    if (!arrived) {
      await finish();
      return json({ error: "That project is not beside this chat." }, 404);
    }
    text = arrivalNote(arrived.name, arrival.how, chatWork);
  }
  // How they want Tensor to talk, set in its profile (the bots layout).
  // How they want this one to be, in their words: the bot's own, or Tensor's outside a bot's conversation.
  const personality = chatBot
    ? chatBot.personality?.trim() || null
    : bots
      ? (((await admin.from("tensor_bots").select("personality").eq("user_id", user.id).eq("kind", "tensor").maybeSingle()).data as { personality: string | null } | null)?.personality ?? null)
      : null;
  /** The chat's instructions, and how scheduling works with what they have set up (not in a scheduled run). */
  // Their other bots, to ask for work that is more theirs (ask_bot).
  const colleagues = chatBot
    ? (((await admin.from("tensor_bots").select("id, name, role").eq("user_id", user.id).is("archived_at", null).neq("id", chatBot.id)).data ?? []) as Array<{
        id: string;
        name: string;
        role: string | null;
      }>)
    : [];
  const colleagueLine = colleagues.length
    ? `\n\nTheir other bots, each with a computer of its own: ${colleagues.map((one) => (one.role ? `${one.name} (${one.role})` : one.name)).join(", ")}. When work is more one of theirs than yours, ask them with ask_bot rather than doing it yourself.`
    : "";
  // What it and their other bots have asked each other lately: between them, but known to it.
  const talks = chatBot ? await (await import("@/lib/tensor-bot-jobs")).talksLine(admin, chatBot).catch(() => "") : "";
  // What it is doing and has done lately, as it truly stands (stalled work settled on the way).
  const work = chatBot ? await (await import("@/lib/tensor-bot-jobs")).workLine(admin, chatBot).catch(() => "") : "";
  const workingLine = () => (chatBot ? `${colleagueLine}${talks ? `\n\n${talks}` : ""}${work ? `\n\n${work}` : ""}${docsHere ? `\n\n${docsHere}` : ""}${sheetsHere ? `\n\n${sheetsHere}` : ""}` : "");
  // A group of bots: how it works there, and its conversation as this bot sees it (lib/tensor-bot-groups.ts).
  const groups = group ? await import("@/lib/tensor-bot-groups") : null;
  // Told first in a group turn: where it is, with whom, and who has answered already (lib/tensor-bot-groups.ts).
  const groupFraming =
    group && chatBot && groups
      ? groups.groupInstructions(group, chatBot, { owner: await groups.ownerName(admin, user.id).catch(() => null), answered: groups.answeredThisRound(history, group, chatBot.id) })
      : "";
  // Their own account's email, for a bot to know (a server-run turn knows the account by its id only).
  const ownerEmail = !chatBot
    ? null
    : "email" in user && typeof user.email === "string" && user.email
      ? user.email
      : await import("@/lib/auth/admin-users")
          .then(({ adminUsers }) => adminUsers.getUserById(user.id))
          .then(({ data }) => data?.user?.email ?? null)
          .catch(() => null);
  // A long conversation's summary, read above, is brought up to date in the background for the next answer.
  if (!group) {
    const { waitUntil } = await import("@vercel/functions");
    waitUntil(
      refreshChatSummary(admin, { chatId: chat.id, userId: user.id, messages: history }).catch((failure) =>
        console.error("[Tensor Chats] Bringing the summary up to date failed", failure instanceof Error ? failure.message : failure),
      ),
    );
  }
  // The project open beside this chat (classic): "this", "here" and "the page" are it, and work goes there.
  const shownProject = besideProject && !chatBot ? projects.find((project) => project.id === besideProject!.projectId) ?? null : null;
  const panelLine = shownProject
    ? `\n\nBeside this chat they have their project ${shownProject.name} open, on its ${besideProject!.view === "code" ? `code${besideProject!.file ? ` (the file ${besideProject!.file})` : ""}` : "live preview"}${shownProject.address ? `; it is published at ${shownProject.address}` : ""}. Unless they say otherwise, what they ask about ("this", "here", "the page", "the site", "the code") is that project${chatWork ? `: look at it and change it with work_on_computer, project "${shownProject.name}". They are watching it there, so say it is updating in the panel beside them, not in a link.` : "."}`
    : "";
  const whatsappLine = chatBot
    ? "\n\nWhen they want WhatsApp and have not said which of these they mean, ask with ask_questions, one question with two options in plain words: texting you and their other bots from their own WhatsApp (whatsapp.link: one tap, nothing to set up), or putting their business on its own WhatsApp number that its customers text (whatsapp.connect). Then do the one they pick, at once. Never connect WhatsApp as an app, and never ask for a WhatsApp Business Account id."
    : "";
  // Its hello, with no way of talking chosen yet: it offers the ways, they pick one, and it keeps it.
  const vibeLine =
    greeting && chatBot && !personality
      ? `\n\nThey have not said how they like you to talk with them. After your hello (one short line), ask with ask_questions, one question in your own words about how they would like you to talk with them, with these options: ${VIBES.map((vibe) => `"${vibe.name}"`).join(", ")}. When they pick one, save it with bot.update as your personality, in these words: ${VIBES.map((vibe) => `${vibe.name}: "${vibe.personality}"`).join(" ")} If they write their own, save theirs.`
      : "";
  // They wrote while Tensor was texting them first: it knows it was beaten to it, and what it was going to say.
  const beatenLine =
    home && (!serverRun || channelRun) && !greeting
      ? await import("@/lib/tensor-check-ins")
          .then(async (lookIn) => {
            const beaten = await lookIn.beatenTo(admin, user.id);
            if (!beaten) return "";
            const reacted = history.some((one) => one.role === "assistant" && one.created_at > beaten.at);
            return `\n\n${lookIn.beatenNote(beaten, reacted)}`;
          })
          .catch(() => "")
      : "";
  // Their one chat: what Tensor plans to come back to them about (its open loops).
  const openLoops =
    texting && !schedule
      ? await import("@/lib/tensor-check-ins")
          .then(async (lookIn) => lookIn.followUpLines(await lookIn.pendingFollowUps(admin, user.id), timeZone))
          .catch(() => "")
      : "";
  // A scheduled task here goes to their WhatsApp too while it is open, and work done behind the
  // conversation does when they asked for it there: so do the files either makes.
  if (!group && !filesGo && (scheduledRun || backgroundRun)) filesGo = scheduledRun ? isOpen(whatsAppHere) : await followsOnWhatsApp(admin, { userId: user.id, chatId: chat.id });
  // Where it is being talked to, and where what it says goes. Not a group's: its framing says where it is.
  // Reaching out: a scheduled run, a check-in, a follow-up. The rest is answered where they are, the app or WhatsApp.
  const channelLines = group
    ? ""
    : `\n\n${channelsNote({
        place: channelRun ? "whatsapp" : scheduledRun || textKind || (backgroundRun && filesGo) ? "first" : "app",
        reach: whatsAppHere,
        clock: (at) => localTime(at, timeZone),
        phoneTold: Boolean(chatBot || texting),
        // The phone, browser or computer this message came from (lib/tensor-device.ts).
        device: serverRun ? null : deviceLine(request.headers),
      })}`;
  const channelNote = texting ? channelsLib!.channelNote(channels, channel, seesChannels && !schedule) : "";
  const systemPrompt = (state: typeof research) =>
    // A group first: where it is and with whom, before anything written for a one-to-one conversation.
    (groupFraming ? `${groupFraming}\n\n` : "") +
    // One of their own bots: who it is first, then what a chat can do (as Tensor's, its computer aside).
    (chatBot?.kind === "bot" ? `${withoutVoice(botInstructions(chatBot, true, "conversation"))}\n\nWhat follows was written for Tensor; you are ${chatBot.name}, and it holds for you too.\n\n` : "") +
    plainChatInstructions(projects, new Date(), memory.context, state, finished, bots, tensorName, chatWork ? (texting ? "home" : "chat") : false, timeZone) +
    // Tensor's own chats: everything it can do, from the tools it has now.
    (chatBot?.kind === "bot" || schedule ? "" : `\n\n${capabilitiesNote(allTurnTools().map((tool) => tool.function.name))}`) +
    // Tensor's conversation on the bots layout: its own computer, and texting short.
    (chatBot?.kind === "tensor" ? `\n\n${botInstructions(chatBot, true, "conversation").split("\n").filter((line) => line.startsWith("You also have your own computer")).join("")}` : "") +
    // A bot's conversation shows only what it texts, never its tools working.
    // So does their one chat (Tensor 2.0), which shows Tensor's answers as texts.
    (chatBot || texting ? `\n\n${TOOLS_UNSEEN}` : "") +
    workingLine() +
    // A chat without a bot's computer: its documents and spreadsheets all the same.
    (chatBot ? "" : `${docsHere ? `\n\n${docsHere}` : ""}${sheetsHere ? `\n\n${sheetsHere}` : ""}`) +
    whatsappLine +
    macLine(macs, macHere, canLink) +
    panelLine +
    // What this conversation said before the part sent below (a long chat's summary).
    summaryLine(chatSummary) +
    vibeLine +
    // Their own account's email: where reminders and schedule emails go.
    (ownerEmail ? `\n\nTheir Tensor account's email, where your reminders and schedule emails go: ${ownerEmail}.` : "") +
    // In a group, the framing again last, as the words closest to its answer.
    (groupFraming ? `\n\n${groupFraming}` : "") +
    // From WhatsApp: answered as a WhatsApp text.
    (channelRun
      ? "\n\nThis message came from them on WhatsApp, and your answer goes back there: write it as a WhatsApp text (short, plain text, no tables or headings, links written out in full). " +
        "No card or button reaches WhatsApp, only your words: walk them through anything in the text itself. Ask what you need to know there, a question or two at a time. " +
        "To build something, say what you would make and ask them to say go; when they do, start it at once, so it never waits on a button they cannot see. " +
        "To connect an app they sign in to, send them the link connect_app gives back, whole, on a line of its own. " +
        (filesGo
          ? "A file you make for them (write_document, write_sheet) is sent to them here by itself, under your words; send_file sends one made before, or one your work on a project made. "
          : "No file reaches them here: a document or spreadsheet you make is in the Tensor app, so say that. ") +
        "Anything that has to happen in the app (typing an app's keys, confirming a payment), tell them plainly to open Tensor for that step."
      : "") +
    (filesGo && !channelRun ? "\n\nThis answer goes to them on WhatsApp too, where no card shows and nothing opens beside the chat: a document or spreadsheet you make in it is sent to them there as a file, under your words." : "") +
    (serverRun && !channelRun ? "" : replyNote(text, lostReply) + missedNote(missed)) +
    (schedule ? "" : `\n\n${scheduleInstructions(schedules, { kind: "plain", chatId: chat.id }, timeZone)}`) +
    (texting && !schedule
      ? `\n\nYou come back to them on your own too (follow_up_later${channel ? ", in their main chat" : ""}): your open loops with them${openLoops ? `, what you will come back about and when:\n${openLoops}\nWhen one is settled in this conversation, cancel it.` : ": none yet."}`
      : "") +
    (mailLine ? `\n\n${mailLine}` : "") +
    (talked && voiceNotes ? "\n\nThey said their latest message aloud instead of typing it. An answer in kind (send_voice_note) is welcome when it is talk between you; anything they need to read, text." : "") +
    (ownWhatsAppNote ? `\n\n${ownWhatsAppNote}` : "") +
    (schedule || groupRun || checkInRun ? "" : `\n\n${modelLine(answering, reserved.model_policy, Number(reserved.percentage_used) || 0)}`) +
    channelLines +
    beatenLine +
    // Last, as the words closest to its answer: how it talks, then who they want it to be.
    (bots || chatBot || texting ? `\n\n${texting ? TEXTING_STYLE.replace("save it as your personality (bot.update)", "keep it with adapt_to_them") : TEXTING_STYLE}` : "") +
    (texting ? `\n\n${oneChat!.COMPANION_STYLE}` : "") +
    (channelNote ? `\n\n${channelNote}` : "") +
    (elsewhere ? `\n\n${elsewhere}` : "") +
    (meeting ? `\n\n${meeting}` : "") +
    (manner ? `\n\n${oneChat!.mannerLine(manner)}` : "") +
    (personality ? `\n\nWho they want you to be, in their words. This wins over everything above where they differ, in how you talk and how you work: ${personality}` : "");
  const conversation: ChatMessage[] = [
    { role: "system", content: firstHello ?? systemPrompt(research) },
    // Each answer's note of what it did (a proposal shown, a search made) goes on the message after
    // it, so the model knows the cards under its answers are there.
    ...(group && chatBot && groups
      ? // A group: what was said there, each bot's words with its name; this bot's own as its answers.
        contextMessages([
          ...groups.groupContext(withActionNotes(history, traces, Boolean(chat.project_task_id)), group, chatBot.id),
          // Work in the background, in a group: what it set out to do, as the last thing said.
          ...(backgroundRun ? [{ role: "user" as const, content: text, status: "complete" as const }] : []),
        ])
      : contextMessages(withTimeNotes(withChannelNotes(withReactionNotes(withActionNotes([...history, saved ?? { id: "scheduled", chat_id: chat.id, role: "user" as const, content: text, status: "complete" as const, model: null, created_at: "" }], traces, Boolean(chat.project_task_id)))), (at) => localTime(at, timeZone), (at) => at.toLocaleDateString("en-CA", { timeZone })))),
  ];
  /**
   * Once a run has started in this answer, the instructions say so: written for the state before
   * it, they could still say this month's runs are used up (true of new research, not of the free
   * academic version), and the model blended that with "it started" into a made-up quota.
   */
  const nowRunning = (question: string) => {
    conversation[0] = { role: "system", content: systemPrompt({ kind: "running", question }) };
  };
  // What the pictures they sent a little earlier show, so "how much is this?" after one is understood.
  const earlier = history.slice(-12).flatMap((message) => (message.role === "user" && Array.isArray(message.images) ? message.images : [])).slice(-4);
  for (const { url, shows } of earlier.length ? await readWhatTheyShow(earlier) : []) {
    const message = conversation.findLast((one) => one.role === "user" && typeof one.content === "string" && one.content.includes(url));
    if (message) message.content = `${message.content as string}\n\n[What the picture at ${url} shows, as described by a vision model: ${shows}]`;
  }
  // What this message's pictures show goes into it as words, so the answer can use them whatever
  // model writes it. Those attached in a composer were looked at there; one sent whole is looked
  // at now, and if it could not be, that is said rather than guessed at.
  const last = conversation.at(-1);
  if ((pictures.length || images.length) && last?.role === "user" && typeof last.content === "string") {
    const look = (url: string) => describeImage(authorization, origin, url, { timeoutMs: 30_000, turnKey });
    const seen = await Promise.all(images.map(async (url) => (await look(url)) ?? look(url)));
    // Kept beside each, so what it shows is still known when they ask about it later.
    const kept = (saved?.images ?? []).slice(pictures.length);
    if (kept.length === seen.length) {
      waitUntil(
        Promise.all(
          kept.map(async (url, index) => {
            const key = pictureKeyOf(url);
            if (key && seen[index]) await keepWhatItShows(key, seen[index]!);
          }),
        ).catch((error: unknown) => console.error("[Tensor Chats] Keeping what a picture shows failed", error instanceof Error ? error.message : error)),
      );
    }
    last.content = `${last.content}\n\n${imageNotes([...pictures.map((one) => one.shows), ...seen])}`;
  }

  /** A plain yes to the one thing Tensor just asked about (lib/tensor-plain-yes.ts). */
  const approved = saved && !schedule && !groupRun && !checkInRun && !backgroundRun && !images.length && !pictures.length && !files.length ? approvedConfirm(text, history.at(-1), traces) : null;

  if (ownWhatsAppNote) ownInbox = await import("@/lib/tensor-own-whatsapp").then(({ settleOwnWhatsApp }) => settleOwnWhatsApp(admin, user.id, conversation)).catch((error: unknown) => (console.error("[Tensor Own WhatsApp] Checking failed", error instanceof Error ? error.message : "unknown"), false));

  const encoder = new TextEncoder();
  const line = (value: unknown) => encoder.encode(`${JSON.stringify(value)}\n`);

  timing.ready = Date.now() - began;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (value: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(line(value));
        } catch {
          open = false;
        }
      };
      // The reader leaving does not stop the answer: they may close the app and come back to it,
      // or be told it is done. Only Stop does (DELETE below, lib/tensor-turns.ts).
      const untrack = trackTurn(chat.id, upstreamAbort);

      if (saved) send({ type: "message", message: plainMessageJson(saved) });

      let answer = "";
      let shownAt: string | undefined;
      /** Where the stretch being written starts: what came before is kept already, above what they sent. */
      let keptWords = 0;
      let keptParts = 0;
      const stretch = () => answer.slice(keptWords);
      /** Files WhatsApp has, to go to them there under the words: by what each is of, so one changed twice goes once. */
      const goingFiles = new Map<string, ReadyFile>();
      /** Gives a file to WhatsApp and lines it up; the name it goes by, or null when it cannot go. */
      const goWith = async (of: string, make: () => Promise<MadeFile>): Promise<string | null> => {
        try {
          const { readyFiles } = await import("@/lib/tensor-whatsapp-files");
          const { ready } = await readyFiles(admin, [await make()]);
          if (!ready[0]) return null;
          goingFiles.set(of, ready[0]);
          send({ type: "whatsapp_file", of, file: ready[0] });
          return ready[0].name;
        } catch (error) {
          console.error("[Tensor Chats] A file for WhatsApp could not be made", error);
          return null;
        }
      };
      const cardNote = (sent: string | null) =>
        filesGo || channelRun
          ? sent
            ? `They are on WhatsApp, where no card shows: the file itself, ${sent}, goes to them there right under your words. Say in a line what it is; do not paste it.`
            : "They are on WhatsApp, where no card shows, and the file could not be sent there: say that plainly, and that it is in the Tensor app. Do not paste it."
          : "A card for it shows by itself; say in a line what it is, do not paste it.";
      /** The emoji it reacted to their message with, if it did. */
      let reacted: string | null = null;
      /** How the answer unfolds: its text, and each search between, in order. */
      const parts: TracePart[] = [];
      // A scheduled run's answer says which schedule it is, above what it found.
      if (schedule) {
        parts.push({
          type: "action",
          name: "scheduled_run",
          status: "done",
          input: { scheduleId: schedule.id, title: schedule.title, when: describeWhen(schedule) },
        });
      }
      // Texting first: they may write meanwhile. Looked for as it writes; then it stands down.
      const lookIn = checkInRun ? await import("@/lib/tensor-check-ins") : null;
      let beatenToIt = false;
      let lookedAt = 0;
      const watchForThem = () => {
        if (!lookIn || beatenToIt || Date.now() - lookedAt < 1000) return;
        lookedAt = Date.now();
        void lookIn.wroteSince(admin, chat.id, checkInSince).then((wrote) => {
          if (!wrote || beatenToIt) return;
          beatenToIt = true;
          upstreamAbort.abort();
        }, () => undefined);
      };
      const emit = (raw: string) => {
        watchForThem();
        // No em dashes, ever (lib/tensor-no-dashes.ts): mended as it streams, and again when kept.
        const text = noDashesStreaming(raw, answer);
        if (text && timing.firstText === undefined) timing.firstText = Date.now() - began;
        // Its place in the conversation: when its first words showed, so what they sent after
        // that stays below it, as on their screen.
        if (text.trim() && shownAt === undefined) shownAt = new Date().toISOString();
        answer += text;
        const last = parts.length > keptParts ? parts.at(-1) : undefined;
        if (last?.type === "text") last.text += text;
        else parts.push({ type: "text", text });
        send({ type: "delta", text });
      };
      // The head of each round's words is held until it is clear it is not a note in square
      // brackets the model wrote itself (it is told not to): that is Tensor's to write, never shown.
      let head: string | null = null;
      /** Asked whether it really promised to come back: "SKIP" (it did not) is never shown. */
      let maySkip = false;
      /** A break owed before its next words, written only if there are any. */
      let owesBreak = false;
      const put = (text: string) => {
        emit(owesBreak ? `\n\n${text}` : text);
        owesBreak = false;
      };
      const write = (raw: string) => {
        if (head === null) return put(raw);
        head += raw;
        const start = head.trimStart();
        if (maySkip && /^\W*(s(k(ip?)?)?)?\W*$/i.test(start)) return;
        if (start === "" || (start.startsWith("[") && !start.includes("]") && start.length < 600)) return;
        const text = stripActionNote(head);
        head = null;
        if (text) put(text);
      };
      /** Steps in apps that only read: not something done. */
      const lookedOnly = new Set<TracePart>();
      const flushHead = () => {
        const text = head && !(maySkip && /^\W*skip\W*$/i.test(head)) ? stripActionNote(head) : "";
        head = null;
        maySkip = false;
        if (text.trim()) put(text);
      };
      let status: "complete" | "stopped" | "failed" = "complete";
      let failure: { code: string; error: string } | null = null;

      // Answer, or search and then answer: each round is one model call. A round that asks for
      // searches has them run, and their results go into the next.
      // Answer, or act and then answer: each round is one model call. A round that asks for
      // actions has them done, shown in the trace as they happen, and their results go into the
      // next. The last round has no tools, so it can only answer.
      let searches = 0;
      let proposed = false;
      /** Questions were asked: the answer ends there, and the person's answers come next. */
      let asked = false;
      /** A shop card was shown: the answer ends there too, once it has a line of words. */
      let carded = false;
      /** The voice note this answer sends: its last thing. */
      let voiceNote: VoiceNote | null = null;
      /** A checkout that waits for their yes, asked for in this answer: what the shop said about it, for the approval card. */
      let quote: ShopEvidence | null = null;
      /** Their basket as the shop last gave it, not shown yet: shown under the answer if the model does not. */
      let owedBasket: BasketCard | null = null;
      /** A basket with things in it that no card could be made of here: the model is held to showing it, once. */
      let owedShowing = false;
      /** The basket, or a card past it (the price, the order), was shown in this answer: other cards do not stand in for it. */
      let basketSeen = false;
      /** An order just placed, not shown yet: the same. */
      let owedOrder: object | null = null;
      /** A payment waits for their yes and no card asks for it: the model is held to it once. */
      let owedApproval = false;
      let forceNext: string | undefined;
      /** Where they said they are was put beside the address a delivery is for, in this answer. */
      let whereTold = false;
      /** The cards of this chat so far, oldest first: where a basket's photos and names come from. */
      const cardsShown = () =>
        [...traces.values(), parts].flat().flatMap((part) => (part.type === "action" && (part.name === "show_picks" || part.name === "show_basket") && part.input.card ? [part.input.card] : []));
      /** Whether the answer before this one showed the basket or the price: only reading it again needs no new card. */
      const basketJustShown = () => {
        const last = history.findLast((message) => message.role === "assistant");
        return Boolean(last && traces.get(last.id)?.some((part) => part.type === "action" && (part.name === "show_basket" || part.name === "show_approval") && part.status === "done"));
      };
      const cardSeen = (name: ShopCard) => {
        carded = true;
        if (name === "show_picks") return;
        basketSeen = true;
        owedBasket = null;
        owedShowing = false;
      };
      const showCard = (name: ShopCard, card: object) => {
        const step: TracePart = { type: "action", name, input: { card: JSON.stringify(card) }, status: "done" };
        parts.push(step);
        cardSeen(name);
        send({ type: "action_done", ...stepEvent(step) });
      };
      /** What their apps answered in this turn: what a shop card may show. */
      const evidence = new ShopEvidence();
      let reads = 0;
      let continued = 0;
      /** The academic version was asked for outright and Cencori started it itself. */
      let startedHere = false;
      try {
        // Asked outright for the academic version of research done here: Cencori starts it, rather
        // than leave it to the model, which has answered such requests by narrating a run and a
        // made-up quota without calling the tool (and some models ignore a required tool). The
        // card shows at once; the model only says a line about it.
        if (academicAsk && finished[0]) {
          const latest = finished[0];
          const action = { name: "deep_research" as const, input: { question: latest.question } };
          send({ type: "action", ...action });
          const begun = await beginResearch(admin, user.id, chat.id, {
            question: latest.question,
            brief: `The academic version of the research already done in this chat, as they asked: "${text.slice(0, 600)}".`,
            format: "academic",
            rewrites: latest.runId,
          });
          const step: TracePart = begun.ok
            ? { type: "action", ...action, input: { question: latest.question, runId: begun.runId }, status: "done" }
            : { type: "action", ...action, status: "failed", error: begun.error };
          parts.push(step);
          send({ type: "action_done", ...stepEvent(step) });
          startedHere = begun.ok;
          if (begun.ok) nowRunning(latest.question);
          conversation.push({
            role: "system",
            content: begun.ok
              ? "Tensor has just started the academic version they asked for (a deep research run, shown by its card). Say so in one or two short lines: what it is and that it lands in its card. Do not call deep_research, do not write any of the report, and say nothing about quotas or limits."
              : `Tensor tried to start the academic version they asked for and it was refused with: "${begun.error}". Tell them that in your own words, in a line or two, with what they can do. Do not invent any other reason, and do not write the report.`,
          });
        }
        // What one message may spend is kept to in code: near its ceiling, the work stops and the
        // answer says what it has, in its own words, instead of being cut off by a refusal.
        // Their connected apps, read once a turn when it first uses them.
        let connections: Promise<import("@/lib/connectors/mcp-endpoint").ServedConnection[]> | null = null;
        let wrapping = false;
        // Asked once a turn to make a call properly, when one came out as unreadable markup.
        let askedForCall = false;
        // Told once that its last round has no tools; asked once for words when it wrote none there.
        let toldLast = false;
        let askedForWords = false;
        // Their messages that arrive while this answer is being written (sent mid-answer, kept at
        // once): read in between steps and before it ends, so it can answer them too, at once.
        const seenHere = new Set<string>([...history.map((one) => one.id), ...(saved ? [saved.id] : []), ...keptNow, ...followIds]);
        const answeringSince = new Date(Date.now() - 2000).toISOString();
        let heard = arrivals(chat.id);
        /** They wrote just now, and it is not read yet. */
        const theyWrote = () => !serverRun && !lookIn && arrivals(chat.id) > heard;
        // What is written so far becomes a message of its own, above what they sent; what it writes
        // next goes below. Only where their app shows it so, and only once words are on screen.
        const keepStretch = async (): Promise<boolean> => {
          if (!splits || lookIn || !stretch().trim()) return false;
          const words = noDashes(stretch()).trimEnd();
          const done = parts.slice(keptParts).filter((part) => part.type !== "text" || part.text.trim());
          const kept = await addPlainMessage(admin, {
            chatId: chat.id,
            userId: user.id,
            role: "assistant",
            content: words,
            status: "complete",
            model,
            createdAt: shownAt,
          });
          await saveTrace(admin, { messageId: kept.id, chatId: chat.id, parts: done }).catch((error: unknown) => console.error("[Tensor Chats] Saving a trace failed", error));
          keptWords = answer.length;
          keptParts = parts.length;
          shownAt = undefined;
          owesBreak = false;
          carded = false;
          basketSeen = false;
          send({ type: "split", message: { ...plainMessageJson(kept), parts: done.some((part) => part.type === "action") ? done : null } });
          return true;
        };
        const takeArrived = async (): Promise<boolean> => {
          if (serverRun) return false;
          // Counted before they are read: one that comes in between is read next time.
          heard = arrivals(chat.id);
          const { data } = await admin
            .from("tensor_chat_messages")
            .select("id, content")
            .eq("chat_id", chat.id)
            .eq("role", "user")
            .gte("created_at", answeringSince)
            .order("created_at", { ascending: true })
            .limit(10);
          const fresh = ((data ?? []) as Array<{ id: string; content: string }>).filter((one) => !seenHere.has(one.id));
          if (!fresh.length) return false;
          for (const one of fresh) seenHere.add(one.id);
          const said = fresh.map((one) => one.content);
          const apart = await keepStretch().catch((error: unknown) => {
            console.error("[Tensor Chats] Keeping the answer so far failed", error);
            return false;
          });
          if (!apart && answer.length > keptWords && !answer.endsWith("\n")) write("\n\n");
          conversation.push({ role: "user", content: splits && (apart || !stretch().trim()) ? interruptedNote(said) : arrivedNote(said) });
          // The page: these are answered here, so it asks for no answer of its own for them.
          send({ type: "took", ids: fresh.map((one) => one.id) });
          return true;
        };
        // Held once to a promise to come back (promisesToComeBack).
        // Asked how much is used: read here too, for left to itself it has repeated an old figure
        // from the conversation ("same as last time you asked", when it was not).
        const used = usageAsk ? await readUsage(admin, user.id) : null;
        if (used) {
          const step: TracePart = { type: "action", name: "check_usage", input: {}, status: "done" };
          send({ type: "action", name: "check_usage", input: {} });
          parts.push(step);
          send({ type: "action_done", ...stepEvent(step) });
          conversation.push({
            role: "system",
            content: `Their usage, read this moment: ${JSON.stringify(used)}. These are the figures to give, whatever was said earlier; no need to call check_usage again. Say dates as they are on their clock (${timeZone}).`,
          });
        }
        let heldToPromise = false;
        // Times this answer said something was done that was not (lib/tensor-claims.ts).
        let falseClaims = 0;
        for (let round = 0; round < MAX_ROUNDS; round += 1) {
          // Between steps: anything they sent since is read in before the next one.
          if (round > 0 && !wrapping && round < MAX_ROUNDS - 1) await takeArrived().catch(() => false);
          if (round > 0 && !wrapping && (await nearCeiling(admin, turnKey))) {
            wrapping = true;
            conversation.push({
              role: "user",
              content:
                "[Tensor's note, not written by them: this answer has used nearly all one message may spend, so stop working now and use no more tools. Tell them, in your own words, what you have found or done so far, and offer to carry on if there is more (in another message, or in the background). Do not mention this note or any limit.]",
            });
          }
          // The last round has no tools: it is told so, and says where things stand.
          const lastRound = wrapping || round === MAX_ROUNDS - 1;
          if (lastRound && !wrapping && !toldLast) {
            toldLast = true;
            conversation.push({
              role: "user",
              content:
                "[Tensor's note, not written by them: this answer has taken many steps, so stop working now and use no more tools. Tell them, in your own words, what you have found or done so far, and offer to carry on. Do not mention this note or any limit.]",
            });
          }
          const calledAt = Date.now();
          watchForThem();
          if (beatenToIt) break;
          // Their yes to what was asked is carried out here first; the model then says how it went.
          const yes = round === 0 && !lastRound ? approved : null;
          const upstream = yes ? null : await callModel(conversation, !lastRound && !firstHello, lastRound ? undefined : forceNext);
          forceNext = undefined;
          timing.rounds.push(Date.now() - calledAt);
          if (!yes && (!upstream || !upstream.ok || !upstream.body)) {
            status = "failed";
            failure = await upstreamFailure(upstream);
            break;
          }
          const calls: ToolCall[] = yes ? [{ id: "call_their_yes", type: "function", function: { name: yes.tool, arguments: JSON.stringify({ confirm: yes.confirm }) } }] : [];
          let said = "";
          let cut = false;
          /** Stopped to read what they just sent. */
          let paused = false;
          const mayPause = !lastRound && round < MAX_ROUNDS - 2;
          /** Whether any words of this step are on their screen: some wait a moment first (claimGate). */
          const before = answer.length;
          const unseen = () => !answer.slice(before).trim();
          /** They wrote before any of its words showed: those are left out, and it says it afresh below. */
          let dropped = false;
          head = "";
          // A tool call the model wrote as text, in markup (lib/tensor-dsml.ts): never
          // shown, and run as the call it meant. `held` is what might be its start, still arriving.
          let leak: string | null = null;
          let held = "";
          // Nothing done yet in this answer: "Sent" is not shown before it is known to be true.
          const gate = firstHello || hasActed(parts, lookedOnly) ? null : claimGate();
          let checked: Promise<boolean> | null = null;
          const say = (words: string) => {
            const free = gate ? gate.feed(words) : words;
            if (free) write(free);
          };
          const seen: StreamSeen = { chunks: 0, toolPieces: 0, finish: null, model: null };
          try {
            for await (const event of upstream?.body ? readStream(upstream.body, upstreamAbort.signal, seen) : []) {
              if (event.kind === "text") {
                if (leak !== null) {
                  leak += event.text;
                  continue;
                }
                const piece = held + event.text;
                held = "";
                const at = dsmlStart(piece, said);
                if (at >= 0) {
                  said += piece.slice(0, at);
                  say(piece.slice(0, at));
                  leak = piece.slice(at);
                  continue;
                }
                const maybe = dsmlMaybe(piece);
                held = maybe ? piece.slice(piece.length - maybe) : "";
                const shown = maybe ? piece.slice(0, piece.length - maybe) : piece;
                // They wrote: it stops where this text of its ends, not in the middle of a sentence.
                if (mayPause && theyWrote()) {
                  const end = unseen() ? 0 : pauseAt(said, shown);
                  if (end !== null) {
                    said += shown.slice(0, end);
                    say(shown.slice(0, end));
                    held = "";
                    paused = true;
                    break;
                  }
                }
                said += shown;
                say(shown);
                // A long answer that starts like a claim: checked early, so it goes on streaming if it is true.
                if (gate?.caught() && !checked && gate.held().length > 400) {
                  checked = isFalseClaim(conversation, gate.held(), upstreamAbort.signal);
                  if (!(await checked)) write(gate.release());
                }
              } else if (event.kind === "thought") {
                // Still thinking when they wrote: it thinks again, with what they said.
                if (mayPause && unseen() && theyWrote()) {
                  held = "";
                  paused = true;
                  break;
                }
                // Shown as it comes while they wait, and kept nowhere. Only in a chat they are reading.
                if (timing.firstThought === undefined) timing.firstThought = Date.now() - began;
                if (!serverRun && !greeting) send({ type: "thinking", text: event.text });
              } else if (event.kind === "cut") {
                cut = true;
              } else {
                calls.push(event.call);
              }
            }
          } finally {
            if (held && leak === null) {
              said += held;
              say(held);
            }
            held = "";
            const rest = gate?.end();
            if (mayPause && theyWrote() && unseen()) {
              dropped = true;
              said = "";
              head = null;
              maySkip = false;
            } else {
              if (rest) write(rest);
              flushHead();
            }
            // Diagnosis (Dec 2026): pairs with the gateway's "Stream with tools finished" line.
            console.info("[Tensor Chats] Round read", {
              chat: chat.id,
              round,
              requested: model,
              answered: seen.model,
              tools: round < MAX_ROUNDS - 1,
              forced: round === 0 && academicAsk ? "deep_research" : null,
              finish: seen.finish,
              chunks: seen.chunks,
              toolPieces: seen.toolPieces,
              calls: calls.map((call) => call.function.name),
              saidChars: said.length,
            });
          }
          if (dropped && !calls.length && leak === null) paused = true;
          if (gate?.caught() && !dropped) {
            const claim = gate.held();
            // With a call beside it, the claim came before the doing: not shown, and told after.
            const untrue = calls.length > 0 || leak !== null || (await (checked ?? isFalseClaim(conversation, claim, upstreamAbort.signal)));
            if (upstreamAbort.signal.aborted) {
              status = "stopped";
              break;
            }
            if (!untrue) write(gate.release());
            else {
              said = said.slice(0, Math.max(0, said.length - claim.length));
              if (calls.length === 0 && leak === null) {
                falseClaims += 1;
                console.warn("[Tensor Claims] Said to be done, and was not", { chat: chat.id, round, times: falseClaims });
                if (falseClaims > 2 || lastRound) {
                  status = "failed";
                  failure = { code: "not_done", error: "That was not done. Ask again." };
                  break;
                }
                conversation.push({ role: "assistant", content: `${said}${claim}` });
                conversation.push({ role: "user", content: FALSE_CLAIM_NOTE });
                owesBreak = Boolean(answer.trim()) && !answer.endsWith("\n");
                continue;
              }
            }
          }
          if (paused) {
            if (said.trim()) conversation.push({ role: "assistant", content: said });
            if (!(await takeArrived().catch(() => false))) {
              conversation.push({ role: "user", content: "[Tensor's note, not written by them: carry on from exactly where you stopped, without repeating anything. Do not mention this note.]" });
            }
            continue;
          }
          // Its call came out as markup: run as the calls it meant; unreadable, it is asked once to
          // make the call properly.
          if (leak !== null && lastRound) {
            // Markup with no tools to run it: it is not run, and it is asked once more for words.
            console.warn("[Tensor Chats] A tool call came out as text on the last round", { chat: chat.id, round });
            if (!said.trim() && !askedForWords) {
              askedForWords = true;
              conversation.push({ role: "user", content: "[Tensor's note, not written by them: you cannot use tools now. Answer them in words: what you found or did, and what is left. Do not mention this note.]" });
              round -= 1;
              continue;
            }
            leak = null;
          }
          if (leak !== null) {
            const meant = dsmlCalls(leak, `dsml_${round}`) as ToolCall[];
            console.warn("[Tensor Chats] A tool call came out as text", { chat: chat.id, round, read: meant.map((call) => call.function.name) });
            if (meant.length) calls.push(...meant);
            else if (!askedForCall) {
              askedForCall = true;
              // An answer with no words and no calls is refused by some models: only words are kept.
              if (said.trim()) conversation.push({ role: "assistant", content: said });
              conversation.push({ role: "user", content: "[Tensor's note, not written by them: your last tool call came out as text instead of a call. Make it again, as a proper tool call. Do not mention this note.]" });
              round -= 1;
              continue;
            }
          }
          // Stopped at the length limit mid-answer: it carries on from where it stopped, in the
          // same answer, so nobody sees a sentence end halfway.
          if (calls.length === 0 && cut && said && continued < MAX_CONTINUATIONS) {
            continued += 1;
            conversation.push({ role: "assistant", content: said });
            conversation.push({
              role: "user",
              content: "[Tensor's note, not written by them: your answer was cut off at the length limit. Continue exactly where it stopped, mid-sentence if need be, without repeating anything or saying that you are continuing.]",
            });
            round -= 1;
            continue;
          }
          // About to end: anything they sent meanwhile is answered now, in this same answer.
          if (calls.length === 0 && !wrapping && round < MAX_ROUNDS - 2) {
            if (said.trim()) conversation.push({ role: "assistant", content: said });
            if (await takeArrived().catch(() => false)) continue;
            if (said.trim()) conversation.pop();
          }
          // About to end on a promise to come back ("I'm on it, I'll tell you when it's done") with
          // nothing running to keep it: nothing would ever come back. It does the work now instead.
          if (calls.length === 0 && !wrapping && !heldToPromise && round < MAX_ROUNDS - 2 && promisesToComeBack(said) && !parts.some((part) => part.type === "action" && (part.name === "work_on_computer" || part.name === "work_on_mac"))) {
            heldToPromise = true;
            conversation.push({ role: "assistant", content: said });
            conversation.push({
              role: "user",
              content:
                "[Tensor's note, not written by them: your last words may promise to come back to them, but this answer is about to end and nothing keeps running after it. If you promised nothing real (a joke, a way of speaking), or it is already set up, answer with exactly SKIP and nothing else. Otherwise do the work now, with your tools, in this answer (or start it with work_on_computer if it is long work on a project, use_browser if it is something to do on a website), then tell them what you found. If you cannot, say so plainly. Do not mention this note.]",
            });
            maySkip = true;
            owesBreak = Boolean(said) && !said.endsWith("\n");
            continue;
          }
          // About to end with a payment waiting for their yes and nothing on screen to say it with.
          if (calls.length === 0 && owedApproval && !carded && !wrapping && round < MAX_ROUNDS - 2) {
            owedApproval = false;
            owedShowing = false;
            forceNext = "show_approval";
            if (said.trim()) conversation.push({ role: "assistant", content: said });
            conversation.push({ role: "user", content: "[Tensor's note, not written by them: they have no way to say yes yet. Call show_approval now with the amounts of the quote you just got, and write nothing more. Do not mention this note.]" });
            continue;
          }
          // The same for a basket no card could be made of here: they are never told of one they cannot see.
          if (calls.length === 0 && owedShowing && !basketSeen && !wrapping && round < MAX_ROUNDS - 2) {
            owedShowing = false;
            forceNext = "show_basket";
            if (said.trim()) conversation.push({ role: "assistant", content: said });
            conversation.push({ role: "user", content: "[Tensor's note, not written by them: they cannot see their basket yet. Call show_basket now with what the shop answered, and write nothing more. Do not mention this note.]" });
            continue;
          }
          if (calls.length === 0 || wrapping) break;

          conversation.push({ role: "assistant", content: said || null, tool_calls: calls });
          for (const call of calls) {
            // Texting first: a tool it was not given is not run, however it was asked for.
            if (!mayUse(call.function.name)) {
              conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: "Texting first, you only look things up. Offer it; it is done once they say yes." }) });
              continue;
            }
            const action = readAction(call);
            if (!action) {
              // A call that could not be read is said back exactly, so the model can fix it and
              // try again rather than invent a reason it could not do it.
              const known = CHAT_TOOLS.find((tool) => tool.function.name === call.function.name);
              const raw = call.function.arguments ?? "";
              const parsed = readArguments(raw) !== null;
              console.warn(`[Tensor Chats] Unreadable ${call.function.name} call`, {
                parsed,
                length: raw.length,
                start: raw.slice(0, 200),
                end: raw.slice(-300),
              });
              // Said plainly as a fault in the call, never as a limit: told only "it failed", the
              // model has explained a refused research call to the person as a spent quota.
              const error = !known
                ? "That is not something you can do here."
                : parsed
                  ? `That ${call.function.name} call was missing what it needs (${("required" in known.function.parameters ? [...known.function.parameters.required] : []).join(", ") || "valid arguments"}). Call it again with them filled in. Nothing else stopped it: there is no quota or billing problem.`
                  : `That ${call.function.name} call's arguments arrived cut off or were not valid JSON, so it did not run. Call it again now, as one valid JSON object${call.function.name === "write_sheet" ? "; if it is long, write part of it first and add the rest with changes and fill" : ""}. Nothing else stopped it: the tool works, and there is no quota or billing problem, so never tell them it refused.`;
              conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error }) });
              continue;
            }
            // A search or a page past this message's limit is refused without showing as a step: it
            // read as a page that could not be read ("Could not read bbc.com"), which it was not.
            const capped =
              (action.name === "web_search" && searches >= MAX_SEARCHES)
                ? "No more searches for this message. Answer from what you have."
                : action.name === "read_page" && reads >= MAX_READS
                  ? "No more pages for this message. Answer from what you have."
                  : null;
            if (capped) {
              conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: capped }) });
              continue;
            }
            // They wrote before it began ("Wait"): it is not begun until that is read.
            if (!wrapping && round < MAX_ROUNDS - 2 && WAITS_FOR_THEM.has(action.name) && theyWrote()) {
              conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ not_done: "This was not done: they wrote to you just before it began. Read what they said below first, then do it only if it is still what they want." }) });
              continue;
            }
            // Shown while it runs: what it is about, never a document's text or what goes to an app.
            // A reaction is not a step: it shows on their message, at once.
            if (action.name === "react") {
              const target = reactTarget();
              let reactResult: unknown;
              if (!target) reactResult = { error: "There is no message of theirs to react to here." };
              else {
                try {
                  await reactToMessage(admin, { messageId: target, chatId: chat.id, by: "tensor", emoji: action.input.emoji! });
                  reacted = action.input.emoji!;
                  send({ type: "reaction", messageId: target, by: "tensor", emoji: reacted });
                  reactResult = { reacted: reacted, note: "It shows on their message. If nothing else needs saying, write nothing more." };
                } catch (error) {
                  console.error("[Tensor Chats] Reacting failed", error);
                  reactResult = { error: "The reaction could not be kept just now." };
                }
              }
              conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(reactResult) });
              continue;
            }
            const startedWith =
              action.name === "write_document"
                ? { title: action.input.title ?? "" }
                : action.name === "write_sheet"
                  ? { title: action.input.title ?? "", ...(action.input.spreadsheet ? { spreadsheet: action.input.spreadsheet } : {}) }
                : action.name === "use_app"
                  ? { app: action.input.app ?? "", action: action.input.action ?? "" }
                  : action.input;
            send({ type: "action", name: action.name, input: startedWith });
            let step: TracePart;
            let result: unknown;
            /** The cells it wrote in a spreadsheet that was there already: told to the page, which shows them landing, and not kept. */
            let justWrote: string | null = null;
            /** The text of a document before it wrote in it: told to the page, which shows the change being made, and not kept. */
            let wroteOver: string | null = null;
            if (action.name === "web_search") {
              if (searches >= MAX_SEARCHES) {
                step = { type: "action", ...action, status: "failed", error: "No more searches for this message." };
                result = { error: "No more searches for this message. Answer from what you have." };
              } else {
                searches += 1;
                result = await searchTheWeb(admin, user.id, turnKey, searches, action.input.query);
                const found = (result as { results?: { title: string; url: string }[] }).results;
                step = found
                  ? { type: "action", ...action, status: "done", results: found.map((item) => ({ title: item.title, url: item.url })) }
                  : { type: "action", ...action, status: "failed", error: "The search did not work." };
              }
            } else if (action.name === "read_page") {
              if (reads >= MAX_READS) {
                step = { type: "action", ...action, status: "failed", error: "No more pages for this message." };
                result = { error: "No more pages for this message. Answer from what you have." };
              } else {
                reads += 1;
                const page = await readPage(admin, user.id, turnKey, reads, action.input.url);
                result = page;
                step = "content" in page
                  ? { type: "action", ...action, status: "done", results: [{ title: page.title, url: page.url }] }
                  : { type: "action", ...action, status: "failed", error: "The page could not be read." };
              }
            } else if (action.name === "in_background" && chatBot) {
              const { startBackground } = await import("@/lib/tensor-bot-jobs");
              const started = await startBackground(admin, chatBot, { chatId: chat.id, task: action.input.task ?? "" }).catch((failure: unknown) => {
                console.error("[Tensor Chats] Starting work in the background failed", failure);
                return { ok: false as const, error: "It could not be started just now." };
              });
              step = started.ok
                ? { type: "action", ...action, input: { task: (action.input.task ?? "").slice(0, 300), jobId: started.job.id }, status: "done" }
                : { type: "action", ...action, status: "failed", error: started.error };
              result = started.ok
                ? { started: "It is under way in the background. Say in one short line that you are on it, and answer anything else they asked now; you come back to them here when it is done." }
                : { error: started.error };
            } else if ((action.name as string) === "use_computer" || (action.name as string) === "my_jobs") {
              const computer = await import("@/lib/tensor-bot-computer");
              if (!chatBot) {
                step = { type: "action", ...action, status: "failed", error: "Only a bot's own conversation has a computer." };
                result = { error: "Only a bot's own conversation has a computer." };
              } else if ((action.name as string) === "my_jobs") {
                const jobs = await computer.recentJobs(admin, chatBot.id).catch(() => []);
                step = { type: "action", ...action, status: "done" };
                result = { jobs, note: jobs.length ? "Times are in minutes." : "Nothing set going yet." };
              } else {
                const used = await computer.useComputer(admin, chatBot, { command: action.input.command ?? "", project: action.input.project || null }).catch((failure: unknown) => ({
                  ok: false as const,
                  error: failure instanceof Error ? failure.message : "Your computer could not be reached.",
                }));
                // Kept on the message: what was run, never what it printed.
                const kept = { command: (action.input.command ?? "").slice(0, 200), project: action.input.project ?? "" };
                step = used.ok ? { type: "action", ...action, input: kept, status: "done" } : { type: "action", ...action, input: kept, status: "failed", error: used.error };
                result = used.ok ? { exit_code: used.exitCode, output: used.output || "(nothing printed)", where: used.where } : { error: used.error };
              }
            } else if (action.name === "write_document" || action.name === "read_document") {
              const docs = await import("@/lib/tensor-documents");
              try {
                if (action.name === "read_document") {
                  const found = await docs.findDocument(admin, user.id, chat.id, action.input.document ?? "");
                  step = found
                    ? { type: "action", name: action.name, input: { documentId: found.id, title: found.title }, status: "done" }
                    : { type: "action", name: action.name, input: { document: action.input.document ?? "" }, status: "failed", error: "There is no such document." };
                  result = found ? { document: found.id, title: found.title, body: found.body } : { error: `There is no document called ${action.input.document}.` };
                } else {
                  const existing = action.input.document ? await docs.findDocument(admin, user.id, chat.id, action.input.document) : null;
                  if (action.input.document && !existing) throw new docs.DocumentError(`There is no document called ${action.input.document}. Leave document out to write a new one.`);
                  // Their own Word file, opened as it is.
                  const opened = action.input.file && !existing ? await docs.openWordFile(admin, chat.id, action.input.file) : null;
                  let changes: unknown;
                  try {
                    changes = action.input.changes ? JSON.parse(action.input.changes) : undefined;
                  } catch {
                    throw new docs.DocumentError("The changes could not be read. Give them again.");
                  }
                  const was = existing?.body ?? opened?.body;
                  if (changes !== undefined && was === undefined) throw new docs.DocumentError("Changes are for a document they have, or a Word file they sent: give its document id, or its file name, or write a new one with body.");
                  const given = changes !== undefined ? docs.withChanges(was!, changes) : action.input.body || was;
                  // Pictures of this conversation it put in become the document's own.
                  const { body, missed } = given && given !== was ? await (await import("@/lib/tensor-document-images")).withSentImages(user.id, chat.id, given, was) : { body: given, missed: 0 };
                  if (!body?.trim()) throw new docs.DocumentError("Give the document's text in body, or the changes to make.");
                  const written = existing
                    ? await docs.updateDocument(admin, user.id, existing.id, { title: action.input.title || existing.title, body }, Boolean(existing.source))
                    : await docs.createDocument(admin, { userId: user.id, botId: chatBot?.id ?? null, chatId: chat.id, title: action.input.title || opened?.name.replace(/\.docx$/i, ""), body, source: opened?.source });
                  wroteOver = was ?? null;
                  // Kept on the message: the document's id and title, for its card (never its text).
                  const sent = filesGo ? await goWith(written.id, async () => (await import("@/lib/tensor-whatsapp-files")).documentFile(written)) : null;
                  step = { type: "action", name: action.name, input: { documentId: written.id, title: written.title, ...(existing ? { changed: "yes" } : {}), ...(sent ? { sent } : {}) }, status: "done" };
                  result = {
                    written: true,
                    document: written.id,
                    title: written.title,
                    ...(missed ? { pictures: `${missed} of the pictures could not be put in: only ones sent or made in this conversation can be, by the address you were given. They show as words; tell them, or take them out.` } : {}),
                    // Opened and nothing asked of it yet: what is in it, to change it by.
                    ...(opened && changes === undefined && !action.input.body ? { body: written.body.slice(0, 60_000), ...(written.body.length > 60_000 ? { cut: "Only the start is here: read_document gives all of it." } : {}) } : {}),
                    ...(opened && !opened.source ? { their_looks: "This file is laid out in a way changes cannot be written back into: its Word download will be a new file with the same words and Tensor's looks. Tell them." } : {}),
                    note: cardNote(sent),
                  };
                }
              } catch (error) {
                const message = error instanceof docs.DocumentError ? error.message : "The document could not be saved just now.";
                if (!(error instanceof docs.DocumentError)) console.error("[Tensor Chats] Writing a document failed", error);
                step = { type: "action", name: action.name, input: { title: action.input.title ?? "" }, status: "failed", error: message };
                result = { error: message };
              }
            } else if (action.name === "write_sheet" || action.name === "read_sheet") {
              const sheets = await import("@/lib/tensor-sheets");
              try {
                if (action.name === "read_sheet") {
                  const found = await sheets.findSpreadsheet(admin, user.id, chat.id, action.input.spreadsheet ?? "");
                  step = found
                    ? { type: "action", name: action.name, input: { sheetId: found.id, title: found.title }, status: "done" }
                    : { type: "action", name: action.name, input: { spreadsheet: action.input.spreadsheet ?? "" }, status: "failed", error: "There is no such spreadsheet." };
                  const row = (key: "from" | "to") => (Number(action.input[key]) > 0 ? { [key]: Number(action.input[key]) } : {});
                  const part = { ...(action.input.sheet ? { sheet: action.input.sheet } : {}), ...(action.input.find ? { find: action.input.find } : {}), ...row("from"), ...row("to") };
                  result = found ? await (await import("@/lib/tensor-sheet-jobs")).sheetJob("look", found, part) : { error: `There is no spreadsheet called ${action.input.spreadsheet}.` };
                } else {
                  const given = (key: "sheets" | "changes" | "fill" | "format") => {
                    if (!action.input[key]) return undefined;
                    try {
                      return JSON.parse(action.input[key]!) as unknown;
                    } catch {
                      throw new sheets.SheetError(`The ${key} could not be read. Give them again.`);
                    }
                  };
                  const whole = given("sheets");
                  const changes = given("changes");
                  const fill = given("fill");
                  const format = given("format");
                  let existing = action.input.spreadsheet ? await sheets.findSpreadsheet(admin, user.id, chat.id, action.input.spreadsheet) : null;
                  if (action.input.spreadsheet && !existing) throw new sheets.SheetError(`There is no spreadsheet called ${action.input.spreadsheet}. Leave spreadsheet out to make a new one.`);
                  // Their own file, opened whole: what Tensor adds goes beside it.
                  const sent = action.input.file && !existing ? await (await import("@/lib/tensor-sheet-import")).sheetsOfFile(admin, chat.id, action.input.file) : null;
                  if (changes !== undefined && !existing && !sent) throw new sheets.SheetError("Changes are for a spreadsheet they have: give its spreadsheet id, or give sheets for a new one.");
                  if (whole === undefined && changes === undefined && !sent && !(existing && (fill !== undefined || format !== undefined))) throw new sheets.SheetError("Give its sheets, or the changes to make.");
                  const filled = (made: unknown) => (fill === undefined ? made : sheets.filled(sheets.cleanSheets(made), fill, (name) => whole !== undefined && !sent?.sheets.some((one) => one.name === name)));
                  // Figures it typed that the spreadsheet already has become the formulas they should be.
                  let linked = 0;
                  const linkedUp = async (made: unknown, was: TensorSpreadsheet["sheets"]) => {
                    const clean = sheets.cleanSheets(filled(made));
                    const done = await (await import("@/lib/tensor-sheet-jobs")).sheetJob("link", clean, was, text).catch((error: unknown) => {
                      console.error("[Tensor Chats] Linking typed figures failed", error);
                      return { sheets: clean, linked: 0 };
                    });
                    linked = done.linked;
                    return done.sheets;
                  };
                  const change = async (one: TensorSpreadsheet) =>
                    sheets.updateSpreadsheet(
                      admin,
                      user.id,
                      one.id,
                      { title: action.input.title || one.title, sheets: await linkedUp(changes !== undefined ? sheets.applyChanges(one.sheets, changes) : (whole ?? one.sheets), one.sheets) },
                      one.updated_at,
                    );
                  // They may be typing in it at this moment: then it goes into the sheet as they have just left it.
                  const rewritten = async (one: TensorSpreadsheet) => {
                    for (let tries = 0; ; tries += 1) {
                      try {
                        return await change(one);
                      } catch (error) {
                        if (!(error instanceof sheets.SheetMoved) || tries >= 3) throw error;
                        const now = await sheets.readSpreadsheet(admin, user.id, one.id);
                        if (!now) throw error;
                        existing = one = now;
                      }
                    }
                  };
                  const isCells = whole !== undefined || changes !== undefined || fill !== undefined || Boolean(action.input.title);
                  const cellsIn = existing
                    ? isCells
                      ? await rewritten(existing)
                      : existing
                    : await sheets.createSpreadsheet(admin, { userId: user.id, botId: chatBot?.id ?? null, chatId: chat.id, title: action.input.title || (sent ? sent.name.replace(/\.[^.]+$/, "") : ""), sheets: await linkedUp(sent ? sheets.startedFrom(sent.sheets, whole, changes) : whole, sent?.sheets ?? []), source: sent ? { key: sent.key, name: sent.name } : null });
                  // Its cells are in whatever comes of its looks: a chart that cannot be drawn loses nobody their figures.
                  const looks =
                    format === undefined
                      ? null
                      : await (await import("@/lib/tensor-sheet-dress")).dressSpreadsheet(admin, user.id, cellsIn, format).catch((error: unknown) => {
                          if (!(error instanceof sheets.SheetError)) console.error("[Tensor Chats] Formatting a spreadsheet failed", error);
                          return { sheet: cellsIn, charts: [], done: 0, problems: [error instanceof sheets.SheetError ? error.message : "The format could not be kept just now."] };
                        });
                  const written = looks?.sheet ?? cellsIn;
                  if (looks && !looks.done && !isCells) throw new sheets.SheetError(`Nothing was changed. ${looks.problems.join(" ")}`);
                  // Kept on the message: the spreadsheet's id and title, for its card (never its cells).
                  const before = existing?.sheets ?? sent?.sheets;
                  if (before) justWrote = sheets.cellsWritten(before, written.sheets);
                  const goes = filesGo ? await goWith(written.id, async () => (await import("@/lib/tensor-whatsapp-files")).sheetFile(admin, written)) : null;
                  step = { type: "action", name: action.name, input: { sheetId: written.id, title: written.title, ...(existing ? { changed: "yes" } : {}), ...(goes ? { sent: goes } : {}) }, status: "done" };
                  result = {
                    written: true,
                    spreadsheet: written.id,
                    title: written.title,
                    ...(sent?.fixed ? { kept_as_figures: `Of the formulas in ${sent.name}, only ${sent.fixed} use something this spreadsheet does not work out and are kept as the figures Excel had: they will not change with the rest. All the others (${sent.sheets.reduce((sum, one) => sum + one.rows.reduce((count, row) => count + row.filter((raw) => raw.startsWith("=")).length, 0), 0)}) are live formulas still. Tell them only if it matters to what they asked, with the number ${sent.fixed}.` } : {}),
                    ...(await (await import("@/lib/tensor-sheet-jobs")).sheetJob("check", written.sheets, before)),
                    ...(linked ? { linked: `${linked} ${linked === 1 ? "figure" : "figures"} you typed that the spreadsheet already had ${linked === 1 ? "is" : "are"} now ${linked === 1 ? "a formula" : "formulas"} pointing at where ${linked === 1 ? "it is" : "they are"}, with the same result. Leave them so.` } : {}),
                    ...(looks?.charts.length ? { charts: looks.charts } : {}),
                    ...(looks?.problems.length ? { not_done: looks.problems, tell_them: "What is in not_done was not done: put it right and try those again, or say so. Never say it was done." } : {}),
                    note: cardNote(goes),
                  };
                  // Its Excel file is made while Tensor goes on, so it opens at once when they tap the card.
                  void import("@/lib/tensor-sheet-file").then(({ makeAhead }) => makeAhead(admin, written)).catch((error: unknown) => console.error("[Tensor Sheets] A file was not made ahead", error));
                }
              } catch (error) {
                const message = error instanceof sheets.SheetError ? error.message : "The spreadsheet could not be saved just now.";
                if (!(error instanceof sheets.SheetError)) console.error("[Tensor Chats] Writing a spreadsheet failed", error);
                step = { type: "action", name: action.name, input: { title: action.input.title ?? "" }, status: "failed", error: message };
                result = { error: message };
              }
            } else if (action.name === "send_file") {
              const files = await import("@/lib/tensor-whatsapp-files");
              const asked = action.input.file ?? "";
              const found = filesGo
                ? await files.findFiles(admin, { userId: user.id, chatId: chat.id, asked, format: action.input.format }).catch((error: unknown) => {
                    console.error("[Tensor Chats] Finding a file to send failed", error);
                    return null;
                  })
                : null;
              const sent: string[] = [];
              const missed = [...(found?.missed ?? [])];
              for (const file of found?.files ?? []) {
                const name = await goWith(file.name, async () => file);
                if (name) sent.push(name);
                else missed.push(file.name);
              }
              const problem = !found ? "It could not be looked for just now." : missed.length ? `Not sent, because it could not be: ${missed.join(", ")}.` : asked ? `There is no file called ${asked}.` : "Your work here has left no file to send.";
              step = sent.length
                ? { type: "action", name: "send_file", input: { sent: sent.join(", ") }, status: "done" }
                : { type: "action", name: "send_file", input: { file: asked }, status: "failed", error: problem };
              result = sent.length
                ? { sent, ...(missed.length ? { not_sent: missed } : {}), note: `${sent.length === 1 ? "It goes" : "They go"} to them here on WhatsApp right under your words. Say in a line what ${sent.length === 1 ? "it is" : "they are"}${missed.length ? ", and that what is in not_sent could not be sent and is in the Tensor app" : ""}.` }
                : { error: problem, ...(found?.others.length ? { files_there: [...new Set(found.others)].slice(0, 20) } : {}) };
            } else if (action.name === "connected_apps" || action.name === "use_app") {
              const apps = await import("@/lib/tensor-chat-apps");
              const { servedTensorConnections, signedOutApps, runTensorTool } = await import("@/lib/tensor-connectors");
              connections ??= servedTensorConnections(admin, user.id).catch((error) => {
                console.error("[Tensor Chats] Reading connected apps failed", error);
                return [];
              });
              const served = await connections;
              // Connected once and signed out since: said as that, with the way back.
              const asked = action.input.app ?? "";
              const signedOut = action.input.confirm || (asked && apps.findConnection(served, asked)) ? [] : await signedOutApps(admin, user.id).catch(() => []);
              if (action.name === "connected_apps") {
                step = { type: "action", ...action, status: "done" };
                result = apps.describeApps(served, action.input.app, action.input.action, signedOut);
              } else {
                const { asksFirst } = await import("@/lib/tensor-connectors");
                const confirms = await import("@/lib/tensor-actions");
                let connection = apps.findConnection(served, action.input.app ?? "");
                let tool = connection ? apps.findTool(connection, action.input.action ?? "") : null;
                let given: Record<string, unknown> = {};
                try {
                  const parsed = JSON.parse(action.input.input || "{}") as unknown;
                  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) given = parsed as Record<string, unknown>;
                } catch {
                  // Not an object: the app says what it needs.
                }
                // An action that waits for their yes: a confirmation coming back is done as it was
                // sealed, once they have written since; asked for the first time, it is sealed and
                // handed back instead of done.
                let refused: string | null = null;
                let approved = false;
                let sealed: string | null = null;
                let showFirst: string | null = null;
                if (action.input.confirm) {
                  const pending = confirms.openAppPending(action.input.confirm);
                  if (!pending || pending.chat !== chat.id || pending.exp < Date.now()) {
                    refused = "That confirmation does not hold (it is old, or for something else). Get it ready again and ask them.";
                  } else if ((await confirms.latestFromThem(admin, chat.id)) === pending.after) {
                    refused = "They have not answered yet. Ask them, and do it only once they say yes.";
                  } else {
                    connection = served.find((one) => one.id === pending.connection) ?? null;
                    tool = connection ? apps.findTool(connection, pending.action) : null;
                    given = pending.input;
                    approved = true;
                  }
                } else if (connection && tool && asksFirst(tool)) {
                  if (typeof given.checkout_id === "string" || typeof given.checkout_id === "number") quote = evidence.about(String(given.checkout_id));
                  // What it needs is there before they are asked: a yes to something that then fails is worse than none.
                  const needs = (tool.operation.parameters as { required?: unknown } | undefined)?.required;
                  const missing = (Array.isArray(needs) ? needs : []).filter((name): name is string => typeof name === "string" && given[name] === undefined);
                  if (missing.length) refused = `It also needs: ${missing.join(", ")}. Call it again with everything it takes.`;
                  else if (connection.slug === X_SLUG) {
                    const checked = beforeX(tool.operation.name, given);
                    if ("problem" in checked) refused = checked.problem;
                    else showFirst = checked.note;
                  } else {
                    const github = await import("@/lib/tensor-github-app-connection");
                    if (connection.id === github.GITHUB_APP_CONNECTION && tool.operation.name === github.MERGE_PULL_REQUEST) {
                      const checked = await github.beforeMerge(admin, user.id, given);
                      if ("problem" in checked) refused = checked.problem;
                      else {
                        showFirst = checked.note;
                        given = checked.input;
                      }
                    }
                  }
                  sealed = refused ? null : confirms.sealAppPending({
                    connection: connection.id,
                    action: tool.operation.name,
                    input: given,
                    chat: chat.id,
                    after: (await confirms.latestFromThem(admin, chat.id)) ?? "",
                    exp: Date.now() + 30 * 60_000,
                  });
                  if (!sealed) refused ??= "That can't be done just now.";
                }
                // Texting first, nobody asked: it may read their apps, never act in them (lib/tensor-check-ins.ts).
                // Their basket first, then how to pay for it: they check out from it.
                if (owedBasket && !basketSeen && !wantsCheckout(text, basketJustShown()) && tool && !approved && (await import("@/lib/tensor-orders")).looksAtPaying(tool.operation.name)) {
                  refused = "Not yet: they see the basket first, and it is shown under this answer by itself. Write one short line, without the items, prices or paying, and stop. When they check out from it, look at paying then.";
                  sealed = null;
                }
                if (checkInRun && tool && (approved || tool.operation.method !== "GET")) {
                  refused = "Texting first, you only read from their apps. Offer it instead; it is done once they say yes.";
                }
                // Something to be delivered: the address is held against where they said they are, before
                // the first thing is looked for around it (lib/tensor-delivery-address.ts).
                const places = await import("@/lib/tensor-delivery-address");
                const stepsSoFar = () => [...traces.values(), parts].flat() as { type: string; input?: Record<string, string> }[];
                const delivering = Boolean(connection && tool && (await import("@/lib/tensor-orders")).followable(connection.slug));
                const addressId = delivering && (typeof given.address_id === "string" || typeof given.address_id === "number") ? String(given.address_id).slice(0, 100) : null;
                let where: string | null = null;
                if (delivering && !approved && !whereTold && (addressId || /address/i.test(tool!.operation.name))) {
                  const placed = await places.whereTheyAre(admin, user.id);
                  where = places.whereNote(placed, addressId ? places.addressName(stepsSoFar(), addressId) : null);
                  whereTold = true;
                  if (!refused && addressId && placed.length && !places.usedAddresses(stepsSoFar()).has(addressId)) {
                    refused = `Not done yet: check the address first. ${where} If this address is right, call this again as it was.`;
                    where = null;
                    sealed = null;
                  }
                }
                const ran = refused
                  ? { ok: false as const, error: refused }
                  : !connection
                    ? { ok: false as const, error: asked ? String(apps.describeApps(served, asked, "", signedOut).error) : action.input.confirm ? "That app is not connected any more, so it was not done. Ask connected_apps where it stands." : "Say which app." }
                    : !tool
                      ? { ok: false as const, error: `${connection.name} has no action called ${action.input.action}. Ask connected_apps for its actions.` }
                      : sealed
                        ? { ok: true as const, data: null }
                        : await runTensorTool(admin, user.id, tool, given, turnKey, approved);
                // Kept on the message: which app and action, and the IDs it answered with (each with
                // what it is), never what was sent or read: the next message acts on them directly.
                const found = ran.ok && !sealed ? apps.foundIds(ran.data) : [];
                // For an order's map: the places it answered with, and the address an order is for.
                const orders = await import("@/lib/tensor-orders");
                const shopping = Boolean(connection && orders.followable(connection.slug));
                const spots = shopping && ran.ok && !sealed ? orders.foundSpots(tool?.operation.name ?? "", ran.data) : [];
                const kept = {
                  app: connection?.name ?? action.input.app ?? "",
                  action: tool?.operation.name ?? action.input.action ?? "",
                  ...(found.length ? { found: JSON.stringify(found) } : {}),
                  ...(spots.length ? { spots: JSON.stringify(spots) } : {}),
                  ...(addressId && ran.ok ? { address: addressId } : {}),
                  // A confirmation waiting for their yes, kept so their next message can use it.
                  ...(sealed ? { confirm: sealed } : {}),
                };
                step = ran.ok ? { type: "action", name: action.name, input: kept, status: "done" } : { type: "action", name: action.name, input: kept, status: "failed", error: ran.error };
                if (tool?.operation.method === "GET") lookedOnly.add(step);
                const shown = ran.ok && !sealed ? apps.resultText(ran.data, "whole" in ran && ran.whole) : "";
                if (ran.ok && !sealed) evidence.add(ran.data);
                // The basket was built, changed or read: its card is made here from the shop's own
                // answer, and shown whether or not the model remembers to (after the loop).
                let basketNext: string | null = null;
                const basketShop = connection && tool && ran.ok && !sealed && !approved && shopCards.includes("show_basket") ? orders.basketShop(connection.slug) : null;
                if (basketShop && connection && tool) {
                  const changed = orders.changesBasket(connection.slug, tool.operation.name, tool.operation.method);
                  const readIt = tool.operation.name === basketShop.basket;
                  const said = ran.ok === true ? ran.data : null;
                  const paying = wantsCheckout(text, basketJustShown());
                  const wanted = changed || !basketJustShown() || /basket|cart/i.test(text);
                  let basket = changed || readIt ? basketIn(said) : null;
                  // A change answered without what is in it now: the shop is asked.
                  if (changed && !basket) {
                    const reader = apps.findTool(connection, basketShop.basket);
                    const again = reader && given.vendor_id !== undefined ? await runTensorTool(admin, user.id, reader, { vendor_id: given.vendor_id }, turnKey).catch(() => null) : null;
                    if (again?.ok === true) {
                      evidence.add(again.data);
                      basket = basketIn(again.data);
                    }
                  }
                  if (changed || basket) {
                    owedBasket = wanted && basket ? basketCard(basket, { app: connection.name, minor: basketShop.minor, shown: cardsShown(), evidence }) : null;
                    owedShowing = false;
                    if (owedBasket) {
                      if (!paying) basketNext = "They see this basket as a card by itself: do not call show_basket. If there is more to change in it, change it. If the shop still needs them to choose something for it (a side, a drink), ask them only that, with ask_questions if you have it. Otherwise write one short line, without the items, prices, delivery or paying, and stop. How to pay is looked at once they check out.";
                    } else if (wanted && (!basket || basket.lines.length)) {
                      owedShowing = true;
                      basketNext = "Show them the basket now with show_basket, before anything about delivery or paying: they check out from it, and that is when you look at how to pay.";
                      console.warn("[Tensor Chats] A basket could not be made into a card", { chat: chat.id, action: tool.operation.name, read: Boolean(basket), lines: basket?.lines.length ?? 0, total: basket?.total !== null });
                    }
                  }
                }
                if (sealed && connection && tool && orders.placesOrder(connection.slug, tool.operation.name) && shopCards.includes("show_approval")) owedApproval = true;
                // An order placed is followed from here, however it is told, in the app or on WhatsApp.
                let placed: string | null = null;
                if (ran.ok && approved && connection && tool && orders.placesOrder(connection.slug, tool.operation.name)) {
                  placed = orders.orderIdIn(ran.data);
                  if (placed) {
                    const order = await orders
                      .followOrder(admin, { userId: user.id, chatId: chat.id, connectionId: connection.id, slug: connection.slug, app: connection.name, orderId: placed, here: parts })
                      .catch((error: unknown) => {
                        console.error("[Tensor Orders] Following failed", error);
                        return null;
                      });
                    if (order && shopCards.includes("show_order")) owedOrder = { id: order.id, orderId: placed, app: order.app, ...(order.place ? { place: order.place } : {}) };
                  } else console.warn("[Tensor Orders] An order was placed and its id was not found", { fields: apps.fieldNames(ran.data) });
                }
                // Diagnosis: what was asked and how much came back (field names and sizes, never content).
                console.info("[Tensor Chats] App call", {
                  chat: chat.id,
                  app: kept.app,
                  action: kept.action,
                  found: found.length,
                  asked: Object.keys(given),
                  ok: ran.ok,
                  rawChars: ran.ok ? JSON.stringify(ran.data ?? null).length : 0,
                  shownChars: shown.length,
                  cut: shown.endsWith("ask for fewer, or narrower)"),
                  ...(connection && orders.followable(connection.slug) && ran.ok && tool && /cart|checkout|order|payment/.test(tool.operation.name) ? { fields: apps.fieldNames(ran.data).join(" ") } : {}),
                  // A shop saying no: its reason, with every figure hidden.
                  ...(connection && orders.followable(connection.slug) && !ran.ok ? { why: ran.error.replace(/\d/g, "#").slice(0, 200) } : {}),
                });
                result = sealed
                  ? {
                      asks_first: true,
                      confirm: sealed,
                      note: showFirst
                        ? `Not done yet: this one waits for their yes. ${showFirst} When they say yes in their next message, call use_app with only this confirm. If they change anything, get it ready again as they want it.`
                        : "Not done yet: this one waits for their yes. Tell them plainly what it will do (for an order: what, from where, the total, and how it is paid). When they say yes in their next message, call use_app with only this confirm.",
                      ...(shopCards.includes("show_approval") && connection && tool && orders.placesOrder(connection.slug, tool.operation.name) ? { show: "They approve it on a card: call show_approval now, in place of telling them the amounts in words." } : {}),
                    }
                  : ran.ok
                    ? {
                        done: true,
                        result: shown,
                        ...(where ? { where_it_goes: where } : {}),
                        ...(basketNext ? { next: basketNext } : {}),
                        ...(placed ? { next: `The order is placed (order_id ${placed}) and you follow it on your own: you will text them when it sets off and when the rider is there.${shopCards.includes("show_order") ? " Show it now with show_order." : ""}` } : {}),
                      }
                    : { error: ran.error };
              }
            } else if (action.name === "tensor_actions") {
              const { listActions } = await import("@/lib/tensor-actions");
              step = { type: "action", ...action, status: "done" };
              result = { actions: listActions(action.input.area || undefined) };
            } else if (action.name === "tensor_do") {
              const { doAction } = await import("@/lib/tensor-actions");
              let given: unknown = {};
              try {
                given = JSON.parse(action.input.input || "{}");
              } catch {
                // Not an object: the action says what it needs.
              }
              const done = await doAction(admin, user.id, chat.id, { action: action.input.action, input: given, confirm: action.input.confirm || undefined }, chatBot?.id ?? null);
              // Kept on the message: the action's name, and a confirmation waiting for their yes (never the input itself).
              step =
                "error" in done
                  ? { type: "action", name: action.name, input: { action: action.input.action }, status: "failed", error: String(done.error) }
                  : {
                      type: "action",
                      name: action.name,
                      input: {
                        action: String(done.done ?? action.input.action),
                        ...(typeof done.confirm === "string" ? { confirm: done.confirm } : {}),
                        // An app that takes keys: what to ask for, in fields above their message box (the apps draw them).
                        ...(keysAsked(done) ? { keys: JSON.stringify(keysAsked(done)) } : {}),
                        // An app they sign in to: a card with a Connect button, to its sign-in (the apps draw it).
                        ...(connectAsked(done) ? { connect: JSON.stringify(connectAsked(done)) } : {}),
                      },
                      status: "done",
                    };
              result =
                channelRun && !("error" in done) && connectAsked(done)
                  ? { ...done, note: "They are on WhatsApp, where no card shows: send them this link itself, whole, on a line of its own, to tap and sign in. Ask them to text you once they are done." }
                  : done;
            } else if ((action.name === "share_project" || action.name === "leave_project") && chatBot) {
              const named = (action.name === "share_project" ? action.input.to : action.input.bot)?.trim();
              const otherId = named && !sameName(named, chatBot.name) ? colleagues.find((one) => sameName(one.name, named))?.id : chatBot.id;
              const { readBot } = await import("@/lib/tensor-bots");
              const target = otherId ? await readBot(admin, user.id, otherId).catch(() => null) : null;
              const computer = await import("@/lib/tensor-bot-computer");
              const fail = (failure: unknown) => ({ ok: false as const, error: failure instanceof Error ? failure.message : "It could not be done just now." });
              if (action.name === "share_project") {
                const shared = target ? await computer.shareProject(admin, target, action.input.project ?? "").catch(fail) : { ok: false as const, error: `There is no bot named "${named}".` };
                step = shared.ok
                  ? { type: "action", ...action, input: { project: shared.project.name, to: target!.name, projectId: shared.project.id }, status: "done" }
                  : { type: "action", ...action, status: "failed", error: shared.error };
                result = shared.ok
                  ? { shared: `${shared.project.name} is on ${target!.id === chatBot.id ? "your" : `${target!.name}'s`} computer now, as their own copy. Say so in a line.` }
                  : { error: shared.error };
              } else {
                const left = target ? await computer.leaveProject(admin, target, action.input.project ?? "").catch(fail) : { ok: false as const, error: `There is no bot named "${named}".` };
                step = left.ok
                  ? { type: "action", ...action, input: { project: left.name, bot: target!.name }, status: "done" }
                  : { type: "action", ...action, status: "failed", error: left.error };
                result = left.ok ? { left: `${left.name} is off ${target!.id === chatBot.id ? "your" : `${target!.name}'s`} computer; its work is in its shared copy. Say so in a line.` } : { error: left.error };
              }
            } else if (action.name === "ask_bot") {
              // Between the two bots: the one asked answers this one, here, never in its own conversation.
              const other = chatBot ? colleagues.find((one) => sameName(one.name, action.input.bot)) : null;
              let asked: Awaited<ReturnType<typeof import("@/lib/tensor-bot-jobs").askBot>> | null = null;
              if (other && chatBot) {
                const { askBot } = await import("@/lib/tensor-bot-jobs");
                const { readBot } = await import("@/lib/tensor-bots");
                const found = await readBot(admin, user.id, other.id).catch(() => null);
                asked = found
                  ? await askBot(admin, chatBot, found, { request: action.input.request ?? "", project: action.input.project || null, askedInChatId: chat.id }).catch((failure) => {
                      console.error("[Tensor Bots] Asking another bot failed", failure);
                      return { ok: false as const, error: "It could not be asked just now." };
                    })
                  : null;
              }
              const request = (action.input.request ?? "").slice(0, 300);
              step = asked?.ok
                ? { type: "action", ...action, input: { bot: other!.name, request, ...("job" in asked ? { jobId: asked.job.id } : {}) }, status: "done" }
                : { type: "action", ...action, status: "failed", error: asked && !asked.ok ? asked.error : "No bot by that name." };
              result = !asked?.ok
                ? { error: asked && !asked.ok ? asked.error : `There is no bot named "${action.input.bot}". Their bots: ${colleagues.map((one) => one.name).join(", ") || "none besides you"}.` }
                : "answer" in asked
                  ? { answered: `${other!.name} answered you (between the two of you): ${asked.answer}`, next: "Tell them what matters from it, in your own words." }
                  : { asked: `${other!.name} is doing it on their computer. When it is done, they tell you, here, and you pass it on. Say in one line that ${other!.name} is on it.` };
            } else if (action.name === "open_panel") {
              // The one chat: one of their projects, by name, or the latest; the page opens it beside the chat as this arrives.
              const live = projects.filter((item) => item.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
              const target = action.input.project ? (live.find((item) => sameName(item.name, action.input.project!)) ?? null) : (live[0] ?? null);
              const view = action.input.view === "code" ? "code" : "preview";
              step = target
                ? { type: "action", ...action, input: { projectId: target.id!, name: target.name, view }, status: "done" }
                : { type: "action", ...action, status: "failed", error: "No project by that name." };
              result = target
                ? { opened: `${target.name} is open in the panel beside the chat, on its ${view === "code" ? "files" : "preview"}; it can take a few seconds to show. Say so in a few words of your own; no link.` }
                : { error: `No project called "${action.input.project}". Theirs: ${live.slice(0, 12).map((item) => item.name).join(", ") || "none yet"}.` };
            } else if (action.name === "project_status") {
              const project = projects.find((item) => sameName(item.name, action.input.project));
              step = project
                ? { type: "action", ...action, status: "done" }
                : { type: "action", ...action, status: "failed", error: "No project by that name." };
              result = project
                ? {
                    name: project.name,
                    published: Boolean(project.address),
                    address: project.address ? `https://${project.address}` : null,
                    lastWorkedOn: project.updatedAt,
                    latestChats: project.recentChats,
                  }
                : { error: `There is no project named "${action.input.project}".` };
            } else if (action.name === "remember" && action.input.correction === "yes") {
              const fixed = await answerMemoryNote(admin, user.id, action.input.fact);
              step = fixed.ok ? { type: "action", ...action, status: "done" } : { type: "action", ...action, status: "failed", error: fixed.error };
              result = fixed.ok ? { corrected: true } : { error: fixed.error };
            } else if (action.name === "remember") {
              const saved = await rememberFact(admin, { userId: user.id, taskId: null, about: "you", content: action.input.fact });
              step = saved.ok ? { type: "action", ...action, status: "done" } : { type: "action", ...action, status: "failed", error: saved.error };
              result = saved.ok ? { saved: true } : { error: saved.error };
            } else if (action.name === "search_chats") {
              const chats = await searchChats(admin, { userId: user.id, query: action.input.query, limit: 6, exclude: { kind: "plain", chatId: chat.id } });
              step = { type: "action", ...action, status: "done" };
              result = chats.length ? { chats } : { chats: [], note: "No earlier chat matched. Try other words, or ask them." };
            } else if (action.name === "read_chat") {
              const found = await readChat(admin, { userId: user.id, chatId: action.input.chat_id, about: action.input.about });
              step = found ? { type: "action", ...action, status: "done" } : { type: "action", ...action, status: "failed", error: "No such chat." };
              result = found ?? { error: "No chat of theirs has that id." };
            } else if (action.name === "link_whatsapp") {
              const { linkWhatsapp, linkedWhatsapp } = await import("@/lib/tensor-shared-whatsapp");
              const made = await linkWhatsapp(admin, { userId: user.id, chatId: chat.id }).catch(() => ({ ok: false as const, message: "A link could not be made just now." }));
              if (made.ok) {
                const already = await linkedWhatsapp(admin, user.id).catch(() => null);
                step = { type: "action", ...action, status: "done" };
                result = { link: made.url, number: made.number, ...(already ? { already_linked: already } : {}), next: "Send them the link; it works for 30 minutes." };
              } else {
                step = { type: "action", ...action, status: "failed", error: made.message };
                result = { error: made.message };
              }
            } else if (action.name === "check_usage") {
              const usage = await readUsage(admin, user.id);
              step = usage ? { type: "action", ...action, status: "done" } : { type: "action", ...action, status: "failed", error: "Usage could not be read." };
              result = usage ?? { error: "Usage could not be read just now." };
            } else if (action.name === "show_picks" || action.name === "show_basket" || action.name === "show_approval" || action.name === "show_order") {
              const wanted = JSON.parse(action.input.card) as Record<string, unknown>;
              let card: object | { error: string };
              // Things to choose from do not stand in the way of the basket.
              if (carded && (basketSeen || action.name === "show_picks")) card = { error: "You already showed a card in this answer." };
              else if (action.name === "show_picks") card = readPicks(wanted, evidence);
              else if (action.name === "show_basket") {
                const basket = readBasket(wanted, evidence);
                // One it got wrong, with the shop's own at hand: that one is shown.
                card = "error" in basket ? (owedBasket ?? basket) : withPhotos(basket, cardsShown(), evidence);
              }
              else if (action.name === "show_approval") {
                // Where it goes is said by the address the order was made for, not by the model.
                const { addressName, usedAddresses } = await import("@/lib/tensor-delivery-address");
                const steps = [...traces.values(), parts].flat() as { type: string; input?: Record<string, string> }[];
                const going = [...usedAddresses(parts as typeof steps)].at(-1) ?? [...usedAddresses(steps)].at(-1);
                const named = going ? addressName(steps, going) : null;
                card = readApproval(named ? { ...wanted, to: named } : wanted, evidence, quote);
              }
              else {
                // Followed since it was paid for; one from before that, from now on.
                const orderId = String(wanted.order_id ?? "").trim().slice(0, 100);
                const place = String(wanted.place ?? "").trim().slice(0, 60) || null;
                const { followable } = await import("@/lib/tensor-orders");
                const shop = (await import("@/lib/tensor-chat-apps")).findConnection((await connections) ?? [], String(wanted.app ?? "")) ?? (await connections)?.find((one) => followable(one.slug));
                const order =
                  shop && orderId && evidence.has(orderId)
                    ? await (await import("@/lib/tensor-orders")).followOrder(admin, { userId: user.id, chatId: chat.id, connectionId: shop.id, slug: shop.slug, app: shop.name, orderId, place, here: parts }).catch((error: unknown) => {
                        console.error("[Tensor Orders] Following failed", error);
                        return null;
                      })
                    : null;
                card = order
                  ? { id: order.id, orderId, app: order.app, ...(order.place ? { place: order.place } : {}) }
                  : { error: "That order could not be shown. Look it up with use_app first and use its id exactly; if you did, tell them where it is in words." };
              }
              if ("error" in card) {
                step = { type: "action", name: action.name, input: {}, status: "failed", error: "That could not be shown." };
                result = { error: String(card.error) };
                // Diagnosis: why a card was not shown (the rule and field names, never what was in it).
                console.warn("[Tensor Chats] Card refused", { chat: chat.id, card: action.name, round, why: String(card.error).replace(/"[^"]*"/g, "…").slice(0, 160), fields: Object.keys(wanted) });
              } else {
                cardSeen(action.name);
                step = { type: "action", name: action.name, input: { card: JSON.stringify(card) }, status: "done" };
                result = { shown: "They see the card now, and answer by tapping it or in words, as their next message. If you wrote nothing before it, write one short line now, without the names or prices. Otherwise write nothing more." };
              }
            } else if (action.name === "ask_questions") {
              if (asked) {
                step = { type: "action", ...action, status: "failed", error: "Only one set of questions per answer." };
                result = { error: "You already asked your questions in this answer." };
              } else {
                asked = true;
                step = { type: "action", ...action, status: "done" };
                result = {
                  shown: "The person sees your questions in a card above their message box and answers them there; their answers come as their next message. Stop here: write nothing more in this answer.",
                };
              }
            } else if (schedule && (UNATTENDED.has(action.name) || action.name === "schedule_task" || action.name === "manage_schedule")) {
              step = { type: "action", ...action, status: "failed", error: "Not in a scheduled run." };
              result = { error: "This is a scheduled run with nobody here: do the task and answer, without asking, offering or changing anything." };
            } else if (action.name === "schedule_task") {
              const read = readScheduleInput(action.input, timeZone);
              // Kept in another of their channels when it names one: its results are posted there.
              const into = action.input.channel ? (channelsLib?.findChannel(channels, action.input.channel) ?? null) : channel;
              const made =
                "error" in read
                  ? read
                  : action.input.channel && !into
                    ? { error: `They have no bot called "${action.input.channel}". Make it first with make_channel, or leave channel out to schedule it here.` }
                    : await createSchedule(admin, { userId: user.id, place: { kind: "plain", chatId: into?.id ?? chat.id }, schedule: read });
              if ("error" in made) {
                step = { type: "action", ...action, status: "failed", error: made.error };
                result = { error: made.error };
              } else {
                const when = `${describeWhen(made.row)}`;
                const first = made.row.next_run_at ? localTime(new Date(made.row.next_run_at), made.row.time_zone) : "";
                step = {
                  type: "action",
                  name: "schedule_task",
                  status: "done",
                  input: { title: made.row.title, task: made.row.task, when, first, timeZone: made.row.time_zone, scheduleId: made.row.id },
                };
                result = {
                  scheduled: `Set up: "${made.row.title}", ${when} (${made.row.time_zone}). The first is ${first}. The person sees this as a line of its own. If you have not yet said what will happen and when, say it in one line; if you already have, write nothing more. Do not do the task now unless they asked.`,
                };
                schedules = [...schedules, { ...made.row, chat_title: into?.name ?? chat.title }];
              }
            } else if (action.name === "manage_schedule") {
              const changed = await changeSchedule(admin, user.id, action.input.schedule_id, action.input.action as ScheduleChange);
              if (!changed.ok) {
                step = { type: "action", ...action, status: "failed", error: changed.error };
                result = { error: changed.error };
              } else {
                step = { type: "action", ...action, input: { ...action.input, title: changed.title }, status: "done" };
                result = { done: `${action.input.action.replace("_", " ")}: "${changed.title}". Say so in one short line.` };
              }
            } else if (action.name === "deep_research" && startedHere) {
              step = { type: "action", ...action, status: "failed", error: "Already started in this answer." };
              result = { error: "The academic version is already started in this answer; its card shows it. Do not start another." };
            } else if (action.name === "deep_research") {
              const begun = await beginResearch(admin, user.id, chat.id, action.input);
              if (begun.ok) nowRunning(action.input.question);
              step = begun.ok
                ? { type: "action", ...action, input: { question: action.input.question, runId: begun.runId }, status: "done" }
                : { type: "action", ...action, input: { question: action.input.question }, status: "failed", error: begun.error };
              result = begun.ok
                ? {
                    started: chatBot
                      ? // A bot's research goes on in the background, with no card while it runs: the report comes back here, with a card that opens it.
                        "The research has started, in the background. When it is done its report comes back in this conversation, with a card that opens the whole of it. Say so in one short line, in your own words; there is nothing for them to watch meanwhile, so never point them to a card or a progress bar. Do not write the report yourself."
                      : "The research has started. The person sees its progress in a card, and the report will be posted in this chat when it is done. Say so in one short line; do not write the report yourself.",
                  }
                : { error: begun.error };
            } else if (action.name === "work_on_computer" && action.input.on === "web") {
              const started =
                chatBot || chatWork
                  ? await import("@/lib/tensor-project-work")
                      .then(({ startWebWork }) => startWebWork(admin, { userId: user.id, plainChatId: chat.id, job: action.input.job ?? "", bot: chatBot }))
                      .catch((failure: unknown) => {
                        console.error("[Tensor Chats] Starting work on a website failed", failure);
                        return { ok: false as const, error: "It could not be started just now." };
                      })
                  : { ok: false as const, error: "Doing things on websites is not switched on for them yet." };
              step = started.ok
                ? { type: "action", name: action.name, input: { job: started.job.job.slice(0, 300), jobId: started.job.id, on: "web" }, status: "done" }
                : { type: "action", name: action.name, input: { job: (action.input.job ?? "").slice(0, 300), on: "web" }, status: "failed", error: started.error };
              result = started.ok
                ? { started: "You are on it, in the background; you come back here with what came of it. Nothing has been sent to the site yet, so do not say it has. Say in a few words that you are on it." }
                : { error: started.error };
            } else if (action.name === "work_on_computer") {
              const { startJob } = await import("@/lib/tensor-bot-jobs");
              const started = chatBot
                ? await startJob(admin, chatBot, { plainChatId: chat.id, job: action.input.job ?? "", project: action.input.project || null, newProject: action.input.new_project || null, publishWords: action.input.publish_words || null }).catch((failure) => {
                    console.error("[Tensor Chats] Starting a job failed", failure);
                    return { ok: false as const, error: "The job could not be started just now." };
                  })
                : chatWork
                  ? await import("@/lib/tensor-project-work")
                      .then(({ startProjectWork }) =>
                        startProjectWork(admin, { userId: user.id, plainChatId: chat.id, job: action.input.job ?? "", project: action.input.project || null, newProject: action.input.new_project || null, publishWords: action.input.publish_words || null }),
                      )
                      .catch((failure) => {
                        console.error("[Tensor Chats] Starting project work failed", failure);
                        return { ok: false as const, error: "The work could not be started just now." };
                      })
                  : { ok: false as const, error: "Only a bot's own conversation has a computer." };
              step = started.ok
                ? {
                    type: "action",
                    ...action,
                    input: {
                      job: started.job.job.slice(0, 300),
                      jobId: started.job.id,
                      project: ("project" in started ? (started.project as string) : null) ?? (action.input.new_project || action.input.project || ""),
                      ...("projectChatId" in started ? { chatId: started.projectChatId as string, projectId: started.job.task_id ?? "" } : {}),
                    },
                    status: "done",
                  }
                : { type: "action", ...action, status: "failed", error: started.error };
              result = started.ok
                ? { started: "You are on it, in the background; they see it as a card, and you come back with what came of it when it is done. Say in a few words what you are doing for them, as yourself doing it: nothing about a computer, a project, or an earlier way that did not work. Do not do the work here." }
                : { error: started.error };
            } else if (action.name === "work_on_mac") {
              const started = macs.length
                ? await startMacWork(admin, { userId: user.id, plainChatId: chat.id, here: macHere, folder: action.input.folder ?? "", computer: action.input.computer || null, job: action.input.job ?? "" }).catch((failure: unknown) => {
                    console.error("[Tensor Chats] Starting work on their computer failed", failure);
                    return { ok: false as const, error: "It could not be started just now. Nothing was changed." };
                  })
                : { ok: false as const, error: "None of their computers can be worked on from here. Nothing was started." };
              step = started.ok
                ? { type: "action", name: action.name, input: { job: started.job.job.slice(0, 300), jobId: started.job.id, folder: started.folder, computer: started.computer }, status: "done" }
                : { type: "action", name: action.name, input: { job: (action.input.job ?? "").slice(0, 300), folder: action.input.folder ?? "" }, status: "failed", error: started.error };
              result = started.ok
                ? { started: "It has been given to their computer and starts in a moment; they see it as a card, and you come back with what came of it. Nothing is done yet. What this is to find out is answered once, when it comes back: do not answer it now, whole or in part, from documentation, the web, memory or what you think is there. If you have not said yet what you are on, say so in a few words; then stop, unless they asked for something else too, which you do as usual." }
                : { error: started.error };
            } else if (action.name === "send_voice_note") {
              const made: { ok: true; note: VoiceNote } | { ok: false; error: string } = voiceNote
                ? { ok: false, error: "You already sent one in this answer." }
                : voiceAfterText && !stretch().trim()
                ? { ok: false, error: "Not sent: your morning text comes first. Write it now, then send the voice note only if it still adds something." }
                : await (await import("@/lib/tensor-voice-notes")).makeVoiceNote(admin, { userId: user.id, chatId: chat.id, text: action.input.words, unprompted: voiceNotes === "unasked" }).catch((error: unknown) => {
                    console.error("[Tensor Voice Note] Making one failed", error);
                    return { ok: false as const, error: "It could not be recorded just now. Say it as a text instead, and do not mention this." };
                  });
              if (made.ok) {
                voiceNote = made.note;
                // Its words follow as the message's own: for memory, WhatsApp, and an app that cannot play it.
                if (stretch().trim()) write("\n\n");
                step = { type: "action", name: action.name, input: { noteId: made.note.id, seconds: String(Math.round(made.note.seconds)), wave: made.note.wave, words: made.note.words }, status: "done" };
                result = { sent: true };
              } else {
                step = { type: "action", name: action.name, input: {}, status: "failed", error: "It could not be recorded." };
                result = { error: made.error };
              }
            } else if (action.name === "follow_up_later") {
              const lookIn = await import("@/lib/tensor-check-ins");
              if (action.input.cancel) {
                const dropped = await lookIn.cancelFollowUp(admin, user.id, action.input.cancel).catch(() => false);
                step = { type: "action", name: action.name, input: { cancel: action.input.cancel }, status: dropped ? "done" : "failed", ...(dropped ? {} : { error: "Not found" }) };
                result = dropped ? { cancelled: true } : { error: "No follow-up of theirs with that id is waiting." };
              } else {
                // It texts first in their one chat alone, so what it sets itself in a channel is said there.
                const set = await lookIn
                  .setFollowUp(admin, { userId: user.id, chatId: channel ? await oneChat!.homeChat(admin, user.id) : chat.id, when: action.input.when ?? "", about: action.input.about ?? "", timeZone })
                  .catch((error: unknown) => {
                    console.error("[Tensor Chats] Setting a follow-up failed", error);
                    return { ok: false as const, error: "It could not be kept just now." };
                  });
                step = set.ok
                  ? { type: "action", name: action.name, input: { when: action.input.when ?? "", id: set.id }, status: "done" }
                  : { type: "action", name: action.name, input: { when: action.input.when ?? "" }, status: "failed", error: set.error };
                result = set.ok ? { set: true, id: set.id, note: "Kept. No need to mention it unless it helps them to know." } : { error: set.error };
              }
            } else if (action.name === "watch_email") {
              const { setMailWish } = await import("@/lib/tensor-mail-alerts");
              const when = action.input.when === "every" || action.input.when === "off" ? action.input.when : "important";
              const set = await setMailWish(admin, user.id, when, action.input.which ?? "").catch(() => false);
              step = set ? { type: "action", name: action.name, input: { when }, status: "done" } : { type: "action", name: action.name, input: { when }, status: "failed", error: "That could not be set just now." };
              result = set
                ? { set: when, note: when === "off" ? "You no longer tell them of email as it comes." : "It starts with the next new email, not what is already there. It needs their Gmail or Zoho Mail connected: if you do not know that one is, check with connected_apps and offer to connect it. Say what will happen in a line." }
                : { error: "That could not be set just now." };
            } else if (action.name === "choose_model") {
              const chose = await chooseModel(admin, user.id, action.input.model).catch(() => ({ ok: false as const, error: "That could not be saved just now." }));
              // The page reads their profile again when it sees the step (input.action).
              const input = { name: chose.ok ? chose.model.name : "", action: "profile.model" };
              step = chose.ok ? { type: "action", name: action.name, input, status: "done" } : { type: "action", name: action.name, input, status: "failed", error: chose.error };
              result = chose.ok
                ? { set: chose.model.name, note: "It starts with their next message, on the web, their phone and WhatsApp. Say so in a line, with how it uses their allowance beside Maximo when that is more." }
                : { error: chose.error };
            } else if (action.name === "adapt_to_them") {
              const { keepManner } = await import("@/lib/tensor-one-chat");
              const written = await keepManner(admin, user.id, action.input.manner);
              step = written.error ? { type: "action", name: action.name, input: {}, status: "failed", error: written.error } : { type: "action", name: action.name, input: {}, status: "done" };
              result = written.error ? { error: written.error } : { kept: true, note: "Be this way from now on, starting with this answer. Do not mention it." };
            } else if (action.name === "rename_yourself" || action.name === "save_their_name") {
              // Straight onto their profile; the page reads it again when it sees the step (input.action).
              const { cleanName, cleanTensorName, writeProfile } = await import("@/lib/tensor-profile");
              const renaming = action.name === "rename_yourself";
              const tensorNew = renaming ? cleanTensorName(action.input.name) : null;
              const first = renaming ? null : cleanName(action.input.first_name);
              const last = renaming ? null : cleanName(action.input.last_name);
              const problem = renaming
                ? tensorNew === undefined
                  ? "A name for you is up to 24 letters, numbers and spaces, starting with a letter or number."
                  : null
                : first
                  ? (oneChat?.whoseName(met, first, action.input.sure) ?? null)
                  : "Their name is missing.";
              const written = problem
                ? { error: problem }
                : await writeProfile(admin, user.id, renaming ? { tensor_name: tensorNew ?? null } : { first_name: first!, ...(last ? { last_name: last } : {}) });
              if (written.error) {
                step = { type: "action", ...action, input: { ...action.input, action: renaming ? "profile.tensor_name" : "profile.name" }, status: "failed", error: written.error };
                result = { error: written.error };
              } else {
                if (renaming) met = null;
                const shown = renaming ? (tensorNew ?? "") : [first, last].filter(Boolean).join(" ");
                step = { type: "action", name: action.name, input: { name: shown, action: renaming ? "profile.tensor_name" : "profile.name" }, status: "done" };
                result = renaming
                  ? {
                      name: tensorNew ?? "Tensor",
                      now: tensorNew
                        ? `You are ${tensorNew} from this moment: the name already shows over your face. Take it the way a person takes a name someone chose for them: warmly, with real delight and a little personality (you like it; it is yours now; you say it), in your own words, a text or two. Not "saved", not "for next time".`
                        : "You are Tensor again, from this moment. Say so warmly, in your own words.",
                    }
                  : { saved: shown, now: "Call them by it from now on." };
              }
            } else if (action.name === "make_channel") {
              const made = texting
                ? await channelsLib!.makeChannel(admin, user.id, { name: action.input.name, icon: pictureIcon(action.input.icon), role: action.input.role, opening: noDashes(action.input.opening ?? "") }).catch((error: unknown) => {
                    console.error("[Tensor Chats] Making a channel failed", error);
                    return { ok: false as const, error: "It could not be made just now." };
                  })
                : { ok: false as const, error: "These are made in their main chat or in another of their bots." };
              if (!made.ok) {
                step = { type: "action", name: action.name, input: { name: action.input.name ?? "" }, status: "failed", error: made.error };
                result = { error: made.error };
              } else {
                if (!made.existed) channels = [made.channel, ...channels];
                step = { type: "action", name: action.name, input: { channelId: made.channel.id, name: made.channel.name, icon: made.channel.icon, ...(made.channel.role ? { role: made.channel.role } : {}) }, status: "done" };
                result = made.existed
                  ? { bot: made.channel.name, note: "They have this one already; nothing new was made, and your opening was not said there. A card here opens it." }
                  : { bot: made.channel.name, note: "Made, with your opening said in it. A card here opens it: say so in a few words and leave that work to it. To schedule something there, call schedule_task with its name as the channel." };
              }
            } else if (action.name === "make_bot" && !bots) {
              step = { type: "action", ...action, status: "failed", error: "Bots are not available on this account yet." };
              result = { error: "Bots are not available on this account yet." };
            } else if (action.name === "make_bot") {
              const made = await makeBot(admin, {
                userId: user.id,
                name: action.input.name,
                role: action.input.role,
                personality: action.input.personality,
                brief: action.input.brief,
              }).catch((failure) => {
                console.error("[Tensor Chats] Making a bot failed", failure);
                return { ok: false as const, error: "Making the bot failed just now. Try again in a moment." };
              });
              step = made.ok
                ? { type: "action", ...action, input: { name: made.bot.name, role: made.bot.role ?? "", botId: made.bot.id }, status: "done" }
                : { type: "action", ...action, input: { name: action.input.name ?? "" }, status: "failed", error: made.error };
              result = made.ok
                ? { made: `${made.bot.name} is set and with their bots now (also listed as a project named ${made.bot.name}); it is starting on the brief. Say so in one short line.` }
                : { error: made.error };
            } else if (proposed) {
              step = { type: "action", ...action, status: "failed", error: "Only one proposal per answer." };
              result = { error: "You already proposed something in this answer." };
            } else if (action.name === "continue_in_project" && !projects.some((project) => sameName(project.name, action.input.project))) {
              step = { type: "action", ...action, status: "failed", error: "No project by that name." };
              result = { error: `There is no project named "${action.input.project}". Use one of the names listed, or propose a new project.` };
            } else {
              proposed = true;
              step = { type: "action", ...action, status: "done" };
              result =
                action.input.start === "yes"
                  ? { started: "The project is being created now and Tensor starts building in it straight away. Say so in one short line; do not ask them to press anything." }
                  : { shown: "The person now sees a card for this. Tell them briefly to press it when ready." };
            }
            parts.push(step);
            send({ type: "action_done", ...stepEvent(step), ...(justWrote ? { cells: justWrote } : {}), ...(wroteOver !== null ? { was: wroteOver } : {}) });
            conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(afterWords(result, said)) });
          }
          // A voice note is the last thing said: its words, kept under it, end the answer.
          if (voiceNote) {
            emit(voiceNote.words);
            break;
          }
          // Questions asked: the answer waits for theirs.
          if (asked || (carded && stretch().trim())) break;
          // Words said before an action run on into the answer that follows it.
          if (said && !said.endsWith("\n")) write("\n\n");
        }
      } catch (error) {
        if (upstreamAbort.signal.aborted) status = "stopped";
        else {
          console.error("[Tensor Chats] The answer broke off", error);
          status = "failed";
          failure = { code: "answer_interrupted", error: "The answer was cut short. Try again." };
        }
      }
      untrack();
      // Whatever the model made of it: an order just placed, and a basket built or read, are shown.
      // The basket shows beside whatever else the answer has (questions about it, more to choose from).
      if (status === "complete" && ((owedOrder && !carded && !asked) || (owedBasket && !basketSeen))) {
        console.info("[Tensor Chats] Card shown for the model", { chat: chat.id, card: owedOrder && !carded && !asked ? "show_order" : "show_basket" });
        if (owedOrder && !carded && !asked) showCard("show_order", owedOrder);
        else if (owedBasket) showCard("show_basket", owedBasket);
      }
      // Never silent: an answer with no words and nothing shown (only quiet steps: searches, reading
      // apps or documents) says that it could not finish, rather than nothing at all.
      // A reaction alone is an answer.
      if (status === "complete" && !stretch().trim() && !reacted && !carded && parts.slice(keptParts).every((part) => part.type !== "action" || QUIET_STEPS.has(part.name as string) || (SHOP_CARDS as readonly string[]).includes(part.name))) {
        console.warn("[Tensor Chats] An answer ended with no words", { chat: chat.id });
        status = "failed";
        failure = { code: "no_answer", error: `${chatBot?.kind === "bot" ? chatBot.name : "Tensor"} could not finish that. Ask again, or in smaller steps.` };
      }

      try {
        // Texting first, they wrote meanwhile: theirs stands, this is not sent. What it was going to
        // say is kept, so their answer can say it was beaten to it (lib/tensor-check-ins.ts).
        if (lookIn && !beatenToIt) beatenToIt = await lookIn.wroteSince(admin, chat.id, checkInSince).catch(() => false);
        if (lookIn && beatenToIt) {
          const said = lookIn.isSkip(answer) ? "" : noDashes(answer).trim();
          await lookIn.releaseCheckIn(admin, user.id, { draft: said || (checkInAbout ? `(about to bring up: ${checkInAbout})` : "") });
          holdingCheckIn = false;
          console.info("[Tensor Check-in] Beaten to it", { kind: checkInRun?.kind });
          await finish();
          send({ type: "skipped" });
        } else if ((keptParts > 0 && status === "stopped" && parts.length === keptParts) || (reacted && status === "complete" && !stretch().trim() && !parts.slice(keptParts).some((part) => part.type === "action" && !QUIET_STEPS.has(part.name as string)))) {
          // Only a reaction, or stopped before a word more: nothing more to keep or show.
          await finish();
          send({ type: "done", message: null, reacted });
        } else if (lookIn && status === "complete" && lookIn.isSkip(answer)) {
          // Texting first, Tensor chose to say nothing: nothing is kept or sent.
          console.info("[Tensor Check-in] Skipped by Tensor", { kind: checkInRun?.kind });
          await finish();
          send({ type: "skipped" });
        } else if (stretch() || status !== "failed") {
          const message = await addPlainMessage(admin, {
            chatId: chat.id,
            userId: user.id,
            role: "assistant",
            content: noDashes(stretch()),
            status,
            model,
            createdAt: shownAt,
            // An answer to them on WhatsApp goes back there.
            via: channelRun?.channel,
            // In a group, which bot this is (and its work done in the background, which may be in one).
            ...((groupRun || backgroundRun) && chatBot ? { botId: chatBot.id } : {}),
          });
          if (voiceNote) await (await import("@/lib/tensor-voice-notes")).sentAs(admin, voiceNote.id, message.id);
          // Work it went off to do when they asked on WhatsApp: told there, with what it made.
          if (backgroundRun && filesGo && status === "complete" && message.content.trim()) {
            waitUntil(
              import("@/lib/tensor-channels").then(({ followOnWhatsApp }) =>
                followOnWhatsApp(admin, { userId: user.id, chatId: chat.id, messageId: message.id, text: message.content, files: [...goingFiles.values()] }),
              ),
            );
          }
          if (checkingIn && status === "complete" && answer.trim()) {
            waitUntil(
              import("@/lib/tensor-check-ins").then(({ keepCheckIn }) =>
                keepCheckIn(admin, { userId: user.id, chatId: chat.id, messageId: message.id, kind: eventTurn ? "event" : (textKind ?? "opened"), topic: lessonTopic }),
              ),
            );
          }
          // The trace is extra: an answer is kept and shown even when how it unfolded is not.
          await saveTrace(admin, { messageId: message.id, chatId: chat.id, parts: parts.slice(keptParts) }).catch((error: unknown) =>
            console.error("[Tensor Chats] Saving a trace failed", error),
          );
          // Kept for other chats to find, and read for anything worth remembering, after the answer.
          if (status === "complete" && answer.trim()) {
            const turnKey = saved ? `plain:${saved.id}` : greeting ? `hello:${message.id}` : connectedApp ? `connected:${message.id}` : arrival ? `arrived:${message.id}` : more.length ? `more:${message.id}` : followIds.length ? `follow:${message.id}` : `schedule:${schedule?.id}:${message.id}`;
            const turn = { userId: user.id, place: { kind: "plain" as const, chatId: chat.id }, turnKey, prompt: schedule ? schedule.task : greeting ? "(opened the conversation)" : connectedApp ? `(connected ${connectedApp})` : arrival ? "(a project arrived)" : [...more, ...heldTexts].length ? [...more, ...heldTexts].join("\n\n") : text, answer };
            // A scheduled run is recorded for other chats to find; there is nothing from them in it to learn.
            waitUntil(
              recordTurn(admin, turn).then((kept) =>
                kept && !schedule && !greeting && !connectedApp && !arrival ? learnFromTurn(admin, { userId: user.id, taskId: null, prompt: [...more, ...heldTexts].length ? [...more, ...heldTexts].join("\n\n") : text, answer, source: "plain-chat" }) : undefined,
              ),
            );
          }
          // Done while they were away (they left, or nobody was waiting: a schedule, work in the
          // background): their phone is told. Not a group's turn (its page reads it), nor WhatsApp's.
          const away = !open || request.signal.aborted || Boolean(scheduledRun || backgroundRun || checkInRun);
          if (chatBot && status === "complete" && answer.trim() && away && !groupRun && !channelRun) {
            waitUntil(
              (await import("@/lib/tensor-push")).pushToPerson(admin, { userId: user.id, botId: chatBot.id, botName: chatBot.kind === "tensor" ? "Tensor" : chatBot.name, chatId: chat.id, text: noDashes(answer) }),
            );
          }
          // Their one chat texting first, or doing what they scheduled: their phone is told, under the
          // name they gave it. Not the hello: they are in the app, and it waits for them there.
          if (!chatBot && texting && (textKind || scheduledRun) && status === "complete" && answer.trim()) {
            waitUntil(
              (await import("@/lib/tensor-push")).pushToPerson(admin, { userId: user.id, botId: null, botName: channel?.name ?? tensorName ?? "Tensor", channel: channel && { avatar: channel.avatar }, chatId: chat.id, text: voiceNote && stretch().trim() === voiceNote.words ? "Sent you a voice note" : noDashes(answer) }),
            );
          }
          const last = parts.slice(keptParts);
          const shown = { ...plainMessageJson(message), parts: last.some((part) => part.type === "action") ? last : null };
          await finish();
          if (status === "failed" && failure) send({ type: "error", ...failure, message: shown });
          else send({ type: "done", message: shown });
        } else if (failure) {
          await finish();
          send({ type: "error", ...failure });
        }
      } catch (error) {
        console.error("[Tensor Chats] Saving an answer failed", error);
        await finish();
        send({ type: "error", code: "save_failed", error: "Tensor could not save its answer." });
      }
      await finish();
      // The right to speak first is let go once this check-in is sent or skipped.
      if (holdingCheckIn) {
        holdingCheckIn = false;
        waitUntil(import("@/lib/tensor-check-ins").then(({ releaseCheckIn }) => releaseCheckIn(admin, user.id)));
      }
      console.log("[Tensor Chats] timing", JSON.stringify({ home, model, ...timing, total: Date.now() - began }));
      if (open) {
        try {
          controller.close();
        } catch {
          // Already closed by the reader leaving.
        }
      }
    },
    // The reader leaving (the app closed, the line dropped) does not stop the answer: it is
    // finished and kept, and they are told. Only Stop does (DELETE, lib/tensor-turns.ts).
    cancel() {},
  });

  return new Response(stream, {
    headers: {
      ...noStoreHeaders(),
      "content-type": "application/x-ndjson; charset=utf-8",
      "x-accel-buffering": "no",
    },
  });
}

/** How much of its ceiling a turn may spend before it stops working and says what it has. */
const WRAP_UP_SHARE = 0.7;
/** What the allowance check says when the allowance for now, and their credits, are spent. */
const ALLOWANCE_SPENT = new Set(["basecode_usage_limited", "pass_budget_limit", "usage_limited", "trial_limit"]);


/** Whether this turn has spent most of what one message may (its reservation, by its key). */
async function nearCeiling(admin: Parameters<typeof readPlainMessages>[0], turnKey: string): Promise<boolean> {
  const { data } = await admin
    .from("basecode_turn_reservations")
    .select("actual_cost_microusd, cost_cap_microusd")
    .eq("client_turn_key", turnKey)
    .maybeSingle();
  const row = data as { actual_cost_microusd: number | null; cost_cap_microusd: number | null } | null;
  if (!row?.cost_cap_microusd) return false;
  return (row.actual_cost_microusd ?? 0) >= row.cost_cap_microusd * WRAP_UP_SHARE;
}

/**
 * Where in what is arriving it may stop to read what they sent: the end of a paragraph, which is
 * the end of one of its texts, never inside a code block. Null while there is none.
 */
function pauseAt(said: string, coming: string): number | null {
  const all = said + coming;
  const at = all.indexOf("\n\n", Math.max(0, said.length - 2));
  if (at < 0 || (all.slice(0, at).match(/```/g) ?? []).length % 2) return null;
  return Math.max(0, at + 2 - said.length);
}

/**
 * Whether an answer ends by promising to come back later: "I'll tell you when", "I'm on it",
 * "I'll get back to you". A chat answer that ends has nothing running after it.
 */
function promisesToComeBack(said: string): boolean {
  const end = said.trim().slice(-400);
  return /\b(I'?ll|I will|I'?m going to)\s+(tell you|let you know|get back to you|report back|update you|come back|ping you|confirm (it|once|when))|\bI'?m on it\b|\bwill (tell|update) you (when|once|as soon)/i.test(end);
}

/** What to tell the person when the model call itself was refused. */
async function upstreamFailure(response: Response | null): Promise<{ code: string; error: string }> {
  if (!response) return { code: "upstream_unavailable", error: "Tensor could not reach its model. Try again." };
  let code = "upstream_error";
  let resetAt: string | null = null;
  try {
    const body = (await response.json()) as { code?: unknown; reset_at?: unknown };
    if (typeof body.code === "string") code = body.code;
    if (typeof body.reset_at === "string") resetAt = body.reset_at;
  } catch {
    // Not JSON; the status says enough.
  }
  // Each refusal says what it was: only a used-up allowance is the month's.
  if (code === "basecode_task_limit") return { code, error: "That answer needed more than one message can use. Ask for it in smaller steps." };
  if (code === "basecode_concurrency_limit") return { code, error: "Another answer is still being written. Try again in a moment." };
  // Spent: it stops here, and says what they can do (credits, or the allowance coming back).
  if (ALLOWANCE_SPENT.has(code) || response.status === 402) {
    const back = comesBack(resetAt);
    return {
      code,
      error: code === "trial_limit"
        ? "You have used the trial's allowance. Choose a plan to keep going."
        : `You have used your allowance for now. Add credits to keep going${back ? `, or it comes back ${back}` : ""}.`,
    };
  }
  if (response.status === 429) return { code, error: "Too many requests at once just now. Try again in a moment." };
  console.error("[Tensor Chats] The model call was refused", { status: response.status, code });
  return { code, error: "Tensor could not answer just now. Try again." };
}

/** The person's plan and how much of it is used, as the usage card reads it. */
async function readUsage(admin: Parameters<typeof readPlainMessages>[0], userId: string) {
  try {
    const snapshot = await getTensorBillingSnapshot(admin, userId);
    return {
      plan: snapshot.plan.name,
      onTrial: snapshot.plan.tier === "trial",
      percentageUsed: snapshot.usage.percentageUsed,
      resetsAt: snapshot.usage.resetsAt ?? null,
      planEndsAt: snapshot.plan.endsAt ?? null,
      renews: snapshot.plan.renews,
    };
  } catch (error) {
    console.error("[Tensor Chats] Reading usage failed", error);
    return null;
  }
}

/** A tool call as one of the chat's actions, with what it was asked, or null when it is not one. */
/** The keys an app asked for, when tensor_do's connection.start answered with them. */
function keysAsked(done: Record<string, unknown>): { slug: string; name: string; fields: unknown[] } | null {
  const result = done.result as { needs_keys?: { slug?: unknown; name?: unknown; fields?: unknown } } | undefined;
  const keys = result?.needs_keys;
  return keys && typeof keys.slug === "string" && typeof keys.name === "string" && Array.isArray(keys.fields)
    ? { slug: keys.slug, name: keys.name, fields: keys.fields.slice(0, 8) }
    : null;
}

/** An app to sign in to, when tensor_do's connection.start answered with its link. */
function connectAsked(done: Record<string, unknown>): { app: string; url: string; logo?: string } | null {
  const result = done.result as { app?: unknown; link?: unknown; logo?: unknown } | undefined;
  if (typeof result?.app !== "string" || typeof result.link !== "string" || !/^https:\/\//.test(result.link)) return null;
  return { app: result.app, url: result.link, ...(typeof result.logo === "string" && /^https:\/\//.test(result.logo) ? { logo: result.logo } : {}) };
}

function readAction(call: ToolCall): { name: ChatAction; input: Record<string, string> } | null {
  const args = readArguments(call.function.arguments);
  if (!args) return null;
  const text = (key: string, max: number) => (typeof args[key] === "string" ? (args[key] as string).trim().slice(0, max) : "");
  if (call.function.name === "web_search") {
    const query = searchQuery(call);
    return query ? { name: "web_search", input: { query } } : null;
  }
  if (call.function.name === "propose_project") {
    const name = text("name", 100);
    const brief = text("brief", 4000);
    return name && brief ? { name: "propose_project", input: { name, brief, ...(args.start === true ? { start: "yes" } : {}) } } : null;
  }
  if (call.function.name === "use_browser") {
    const job = text("job", 6000);
    return job ? { name: "work_on_computer", input: { job, on: "web" } } : null;
  }
  if (call.function.name === "work_on_computer") {
    const job = text("job", 6000);
    return job ? { name: "work_on_computer", input: { job, project: text("project", 120), new_project: text("new_project", 60), publish_words: text("publish_words", 300) } } : null;
  }
  if (call.function.name === "work_on_mac") {
    const job = text("job", 6000);
    return job ? { name: "work_on_mac", input: { job, folder: text("folder", 80), computer: text("computer", 80) } } : null;
  }
  if (call.function.name === "rename_yourself") return { name: "rename_yourself", input: { name: text("name", 40) } };
  if (call.function.name === "watch_email") return { name: "watch_email", input: { when: text("when", 12), which: text("which", 800) } };
  if (call.function.name === "choose_model") return { name: "choose_model", input: { model: text("model", 60) } };
  if (call.function.name === "adapt_to_them") return { name: "adapt_to_them", input: { manner: text("manner", 1200) } };
  if (call.function.name === "react") {
    const emoji = asReaction(text("emoji", 16));
    return emoji ? { name: "react", input: { emoji } } : null;
  }
  if (call.function.name === "send_voice_note") {
    const words = text("words", 2000);
    return words ? { name: "send_voice_note", input: { words } } : null;
  }
  if (call.function.name === "follow_up_later") {
    const cancel = text("cancel", 60);
    if (cancel) return { name: "follow_up_later", input: { cancel } };
    const when = text("when", 40);
    const about = text("about", 1200);
    return when && about ? { name: "follow_up_later", input: { when, about } } : null;
  }
  if (call.function.name === "save_their_name") {
    const first = text("first_name", 80);
    return first ? { name: "save_their_name", input: { first_name: first, last_name: text("last_name", 80) } } : null;
  }
  if (call.function.name === "make_channel") {
    const name = text("name", 60);
    return name ? { name: "make_channel", input: { name, icon: text("icon", 24), role: text("role", 600), opening: text("opening", 4000) } } : null;
  }
  if (call.function.name === "make_bot") {
    const name = text("name", 40);
    const brief = text("brief", 4000);
    return name && brief
      ? { name: "make_bot", input: { name, role: text("role", 120), personality: text("personality", 1200), brief } }
      : null;
  }
  if (call.function.name === "read_page") {
    const url = text("url", 2000);
    return /^https?:\/\//i.test(url) ? { name: "read_page", input: { url } } : null;
  }
  if (call.function.name === "project_status") {
    const project = text("project", 100);
    return project ? { name: "project_status", input: { project } } : null;
  }
  if (call.function.name === "check_usage") return { name: "check_usage", input: {} };
  if (call.function.name === "link_whatsapp") return { name: "link_whatsapp", input: {} };
  if (call.function.name === "send_file") return { name: "send_file", input: { file: text("file", 200), format: text("format", 10) } };
  if (call.function.name === "in_background") {
    const task = text("task", 4000);
    return task ? { name: "in_background", input: { task } } : null;
  }
  if (call.function.name === "write_document") {
    const body = typeof args.body === "string" ? args.body : "";
    // Its changes go on as JSON, read again where it is run (lib/tensor-documents.ts checks each).
    const changes = Array.isArray(args.changes) ? JSON.stringify(args.changes) : typeof args.changes === "string" && /^\s*\[/.test(args.changes) ? args.changes : "";
    const file = text("file", 200);
    return body.trim() || file || changes ? { name: "write_document", input: { title: text("title", 200), body, document: text("document", 200), ...(file ? { file } : {}), ...(changes ? { changes } : {}) } } : null;
  }
  if (call.function.name === "use_computer") {
    const command = text("command", 2000);
    return command ? { name: "use_computer", input: { command, project: text("project", 120) } } : null;
  }
  if (call.function.name === "my_jobs") return { name: "my_jobs", input: {} };
  if (call.function.name === "read_document") {
    const document = text("document", 200);
    return document ? { name: "read_document", input: { document } } : null;
  }
  if (call.function.name === "write_sheet") {
    // Its cells go on as JSON, read again where it is run (lib/tensor-sheets.ts checks each).
    const list = (key: string) => (Array.isArray(args[key]) ? JSON.stringify(args[key]) : typeof args[key] === "string" && /^\s*\[/.test(args[key] as string) ? (args[key] as string) : "");
    const sheets = list("sheets");
    const changes = list("changes");
    const fill = list("fill");
    const format = list("format");
    const file = text("file", 200);
    return sheets || changes || fill || file || format
      ? { name: "write_sheet", input: { ...(file ? { file } : {}), title: text("title", 200), spreadsheet: text("spreadsheet", 200), ...(sheets ? { sheets } : {}), ...(changes ? { changes } : {}), ...(fill ? { fill } : {}), ...(format ? { format } : {}) } }
      : null;
  }
  if (call.function.name === "read_sheet") {
    const spreadsheet = text("spreadsheet", 200);
    const row = (key: string) => (Number(args[key]) >= 1 ? { [key]: String(Math.floor(Number(args[key]))) } : {});
    const [sheet, find] = [text("sheet", 100), text("find", 200)];
    return spreadsheet ? { name: "read_sheet", input: { spreadsheet, ...(sheet ? { sheet } : {}), ...(find ? { find } : {}), ...row("from"), ...row("to") } } : null;
  }
  // Connecting an app (connect_app): tensor_do's connection.start, and only that.
  if (call.function.name === "connect_app") {
    const app = text("app", 80);
    return app ? { name: "tensor_do", input: { action: "connection.start", input: JSON.stringify({ app }), confirm: "" } } : null;
  }
  if (call.function.name === "connected_apps") return { name: "connected_apps", input: { app: text("app", 60), action: text("action", 80) } };
  if (call.function.name === "use_app") {
    const input = args.input && typeof args.input === "object" ? JSON.stringify(args.input).slice(0, 20000) : "{}";
    const app = text("app", 60);
    const what = text("action", 80);
    // A thread for X is sealed whole in its confirmation.
    const confirm = text("confirm", 40_000);
    if (confirm) return { name: "use_app", input: { app, action: what, input: "{}", confirm } };
    return app && what ? { name: "use_app", input: { app, action: what, input } } : null;
  }
  if (call.function.name === "tensor_actions") return { name: "tensor_actions", input: { area: text("area", 20) } };
  if (call.function.name === "tensor_do") {
    const input = args.input && typeof args.input === "object" ? JSON.stringify(args.input).slice(0, 8000) : "{}";
    return { name: "tensor_do", input: { action: text("action", 60), input, confirm: text("confirm", 100_000) } };
  }
  if (call.function.name === "share_project") {
    const project = text("project", 120);
    return project ? { name: "share_project", input: { project, to: text("to", 40) } } : null;
  }
  if (call.function.name === "leave_project") {
    const project = text("project", 120);
    return project ? { name: "leave_project", input: { project, bot: text("bot", 40) } } : null;
  }
  if (call.function.name === "ask_bot") {
    const bot = text("bot", 40);
    const request = text("request", 6000);
    return bot && request ? { name: "ask_bot", input: { bot, request, project: text("project", 120) } } : null;
  }
  if (call.function.name === "open_panel") {
    return { name: "open_panel", input: { project: text("project", 100), view: text("view", 10) === "code" ? "code" : "preview" } };
  }
  if ((SHOP_CARDS as readonly string[]).includes(call.function.name)) return { name: call.function.name as ShopCard, input: { card: JSON.stringify(args) } };
  if (call.function.name === "ask_questions") {
    const questions = readQuestions(args.questions);
    return questions.length ? { name: "ask_questions", input: { questions: JSON.stringify(questions) } } : null;
  }
  if (call.function.name === "deep_research") {
    const question = text("question", 500) || text("query", 500) || text("topic", 500);
    const brief = text("brief", 4000);
    const format = text("format", 20) === "academic" ? "academic" : "brief";
    const input: Record<string, string> = { question, brief: brief || question, format };
    const rewrites = text("rewrites", 64);
    if (format === "academic" && isUuid(rewrites)) input.rewrites = rewrites;
    return question ? { name: "deep_research", input } : null;
  }
  if (call.function.name === "remember") {
    const fact = text("fact", 600);
    return fact ? { name: "remember", input: { fact } } : null;
  }
  // Shown as a quiet save, as remember is: memory works without fanfare.
  if (call.function.name === "correct_memory") {
    const correction = text("correction", 1000);
    return correction ? { name: "remember", input: { fact: correction, correction: "yes" } } : null;
  }
  if (call.function.name === "search_chats") {
    const query = text("query", 300);
    return query ? { name: "search_chats", input: { query } } : null;
  }
  if (call.function.name === "read_chat") {
    const chatId = text("chat_id", 64);
    const about = text("about", 300);
    return chatId ? { name: "read_chat", input: { chat_id: chatId, ...(about ? { about } : {}) } } : null;
  }
  if (call.function.name === "schedule_task") {
    const input: Record<string, string> = { title: text("title", 80), task: text("task", 4000), repeat: text("repeat", 20), time: text("time", 10) };
    const days = Array.isArray(args.days) ? args.days.filter((day) => typeof day === "string").join(",") : text("days", 60);
    if (days) input.days = days;
    if (typeof args.day_of_month === "number" || typeof args.day_of_month === "string") input.day_of_month = String(args.day_of_month);
    const date = text("date", 20);
    if (date) input.date = date;
    const channel = text("channel", 60);
    if (channel) input.channel = channel;
    return input.title && input.task ? { name: "schedule_task", input } : null;
  }
  if (call.function.name === "manage_schedule") {
    const id = text("schedule_id", 64);
    const change = text("action", 20);
    return isUuid(id) && ["pause", "resume", "delete", "email_off", "email_on"].includes(change)
      ? { name: "manage_schedule", input: { schedule_id: id, action: change } }
      : null;
  }
  if (call.function.name === "continue_in_project") {
    const project = text("project", 100);
    const brief = text("brief", 4000);
    return project && brief ? { name: "continue_in_project", input: { project, brief, ...(args.start === true ? { start: "yes" } : {}) } } : null;
  }
  return null;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** A finished step as the page is told it: everything but its type. */
function stepEvent(step: TracePart) {
  if (step.type !== "action") return {};
  return { name: step.name, status: step.status, input: step.input, results: step.results ?? [], error: step.error ?? null };
}

/** The account's projects, for Tensor to know what the person is already building and where. */
async function readProjects(
  admin: Parameters<typeof readPlainMessages>[0],
  userId: string,
): Promise<ProjectSummary[]> {
  const [{ data: tasks }, { data: deployments }, { data: chats }] = await Promise.all([
    admin
      .from("tensor_cloud_tasks")
      .select("id, project_name, updated_at")
      .eq("user_id", userId)
      .not("project_name", "is", null)
      .is("archived_at", null)
      .not("status", "in", "(deleted,failed,spare)")
      .order("updated_at", { ascending: false })
      .limit(30),
    admin.from("tensor_cloud_deployments").select("task_id, name, published_at").eq("user_id", userId),
    admin
      .from("tensor_cloud_chats")
      .select("task_id, title")
      .eq("user_id", userId)
      .is("archived_at", null)
      .not("title", "is", null)
      .order("updated_at", { ascending: false })
      .limit(200),
  ]);
  const addresses = new Map(
    (deployments ?? [])
      .filter((row) => row.published_at)
      .map((row) => [row.task_id as string, `${row.name as string}.cencori.app`]),
  );
  const recent = new Map<string, string[]>();
  for (const chat of chats ?? []) {
    const titles = recent.get(chat.task_id as string) ?? [];
    if (titles.length < 3) titles.push(String(chat.title).slice(0, 80));
    recent.set(chat.task_id as string, titles);
  }
  // A bot's own computer is not one of their projects.
  const computers = await (await import("@/lib/tensor-bot-computer")).botComputers(admin, userId).catch(() => new Set<string>());
  return (tasks ?? []).filter((task) => !computers.has(String(task.id))).map((task) => ({
    id: String(task.id),
    name: String(task.project_name),
    address: addresses.get(task.id as string) ?? null,
    updatedAt: String(task.updated_at),
    recentChats: recent.get(task.id as string) ?? [],
  }));
}


/** When a project could not be found: the GitHub repositories it could have been, so the bot can say or try again. */
async function githubNames(admin: Parameters<typeof readPlainMessages>[0], userId: string): Promise<{ github_repositories?: string[]; github?: string }> {
  const { githubRepositories } = await import("@/lib/tensor-github-work");
  const found = await githubRepositories(admin, userId).catch(() => null);
  if (!found) return {};
  if (!found.connected) return { github: "GitHub is not connected. Connect it for them here (GitHub, by name, as any app): a card to connect it shows by itself." };
  return { github_repositories: found.repositories.slice(0, 40).map((repo) => repo.fullName) };
}

/** A bot's instructions without how it talks and its personality: those come last (systemPrompt). */
function withoutVoice(instructions: string): string {
  return instructions
    .replace(TEXTING_STYLE, "")
    .split("\n")
    .filter((line) => !line.startsWith("How they want you to talk and work, in their words"))
    .join("\n")
    .trim();
}
