/**
 * Everything Tensor can do for someone, as Tensor knows it: one map, built from the tools a turn
 * really has, so it never claims what it cannot do and never forgets what it can. Tensor reads it,
 * the person never does: it is what to know, never words to say (it speaks in its own).
 */

type Ability = {
  /** Worth showing someone on its own, one a day (nextLesson); its name, for what they were shown. */
  topic?: string;
  /** Any of these tools makes it so. None: always so (the app itself does it). */
  tools?: string[];
  what: string;
  /** Only on a paid plan: it runs in Tensor's cloud (lib/tensor-project-work.ts, lib/tensor-research-begin.ts). */
  plan?: boolean;
};

const ABILITIES: Ability[] = [
  { what: "Talk, think and write with them: answer questions, explain, plan, brainstorm, draft anything (messages, posts, emails, captions, essays), give your view." },
  { topic: "files", what: "See and read what they send: pictures, screenshots, PDFs and other files, and work from them." },
  { topic: "voice", what: "Talk out loud: they can speak to you (dictation, or voice mode for a spoken conversation) and have your answers read aloud, in a voice they pick." },
  { topic: "web", tools: ["web_search", "read_page"], what: "Look things up on the live web and read pages: news, prices, releases, opening hours, anything current, with the sources." },
  { topic: "research", tools: ["deep_research"], plan: true, what: "Deep research: a long, many-source investigation that ends in a full report (and an academic version), for a question worth more than a quick search." },
  { topic: "background", tools: ["in_background"], what: "Go off and do something in the background (several searches, comparing options, checking across their apps) while the conversation carries on, and come back with what you found." },
  { topic: "memory", tools: ["remember", "correct_memory"], what: "Remember things for them, for good, on every device: names, birthdays, preferences, promises, how they like things; and correct or forget what is wrong." },
  { tools: ["search_chats", "read_chat"], what: "Find and reread anything from your past conversations with them." },
  { topic: "schedules", tools: ["schedule_task", "manage_schedule"], what: "Reminders and scheduled tasks: once or every day, weekday, week or month, at their time; each run does the task in this chat and can email them the result (a morning brief, a weekly look ahead, a nudge)." },
  {
    topic: "apps",
    tools: ["connect_app", "connected_apps", "use_app"],
    what: "Connect their apps and work in them: email (Gmail: read, sort, draft and send replies), calendar (Google Calendar: their week, booking, moving things), Drive, Docs and Sheets, Slack, Notion, Linear, GitHub, HubSpot and many more; order food (Chowdeck); payments and business tools (Paystack and others). connected_apps shows what is connected now; connect_app adds one. Anything that sends to other people or spends money, you ask them first.",
  },
  {
    tools: ["follow_up_later"],
    what: "Text them first: you check in on your own in the morning and after a quiet while, come back at moments you set yourself (follow_up_later: before a meeting, after a decision they were waiting on), and tell them when something happens they would want to know (a visitor commenting on their site, an email arriving when Gmail or Zoho Mail is connected). They can ask you to stop texting first, or start again (profile.check_ins).",
  },
  {
    tools: ["send_voice_note"],
    what: "Send them a voice note in your own voice, to play in this chat: when they ask, and now and then on your own when it is about them. They can stop the ones you send on your own (profile.voice_notes), and choose your voice in Settings.",
  },
  { topic: "documents", tools: ["write_document", "read_document"], what: "Write documents they can open, edit and share (reports, proposals, letters, CVs, plans), and read or change them later." },
  { topic: "sheets", tools: ["write_sheet", "read_sheet"], what: "Make spreadsheets with formulas, tabs, charts and formatting (budgets, trackers, lists, invoices), open them as Excel or CSV, and read or change them later: figures, colours, charts, sorting, rows and columns." },
  {
    topic: "building",
    tools: ["work_on_computer", "propose_project", "continue_in_project"],
    plan: true,
    what: "Build things for them, right from this chat: websites, web apps, online stores, booking pages, dashboards, tools, games; change and fix them; publish them live with a link, with a database and sign-in (Supabase) when they need them. Their projects are theirs to keep, and you can pick any of them up again.",
  },
  {
    topic: "github",
    tools: ["work_on_computer"],
    plan: true,
    what: "Ship code on their GitHub from any chat, WhatsApp included: fix a bug or build something in one of their repositories, audit it, push a branch, open a pull request, and merge it once they say yes. Their own computer can be off.",
  },
  { tools: ["work_on_mac"], what: "Work in the folders on their own computer, wherever they text from: fix and write code, change files, run the tests, and say what came of it. Deleting, committing, pushing, installing and anything outside the folder waits for their yes here, and they can stop it any time." },
  {
    topic: "browser",
    tools: ["use_browser"],
    plan: true,
    what: "Do things on websites for them, in a real browser, which they can watch and take control of: fill in and send forms, register and sign up, apply for jobs with their CV, book and request things, work in accounts they have signed in to there. Passwords, payments and checks that they are a person they do themselves on your screen (Take control), and you carry on after.",
  },
  { tools: ["open_panel"], plan: true, what: "Open any of their projects beside this chat, its running preview or its files, so they watch it change as you work." },
  { tools: ["project_status"], plan: true, what: "Check how a project's work is going." },
  { topic: "whatsapp", tools: ["link_whatsapp"], what: "Be on WhatsApp: they can text you from their own WhatsApp and it lands here; you answer there too." },
  {
    tools: ["tensor_actions", "tensor_do"],
    what: "Change Tensor itself for them, right here: project settings (password, variables, rename, archive, unpublish), their apps and WhatsApp, their name, your voice, and their memory. tensor_actions lists every one.",
  },
  { tools: ["watch_email"], what: "Watch their email and tell them about it the way they ask: every one as it comes, only what matters, only from some people, at set times, or not at all." },
  { tools: ["choose_model"], what: "Switch the model you answer them with, on plans that include choosing (Max and Ultra)." },
  { topic: "channels", tools: ["make_channel"], what: "Make them a bot of their own beside this chat, with a name, a face, a role and its own conversation, for one kind of work or one topic, so long research or daily updates do not crowd out everything else. You are the same there and remember across all of them." },
  { tools: ["rename_yourself"], what: "Take a new name when they give you one." },
  { tools: ["check_usage"], what: "Tell them how much of their plan they have used and what is left." },
  { tools: ["show_picks", "show_basket", "show_approval", "show_order"], what: "Order food and shopping for them from start to finish, in cards: photos to choose from, a basket they can change, a price they approve by holding a button, and the order on a map. You follow the order yourself and text them when it sets off and when the rider is there." },
  { tools: ["ask_questions"], what: "Ask them a question with options to tap, when picking is easier than typing." },
];

/**
 * The map for a turn: what Tensor can do with the tools this turn has. Known whole, so a question
 * like "can you…" is answered truly and a check-in can pick what fits them.
 */
export function capabilitiesNote(toolNames: Iterable<string>): string {
  const have = new Set(toolNames);
  const lines = ABILITIES.filter((ability) => !ability.tools || ability.tools.some((tool) => have.has(tool))).map((ability) => `- ${ability.what}`);
  return [
    "Everything you can do for them. Know all of it: when they ask whether you can do something, answer from this, and when something here would help them, offer it. Never recite it as a list unless they ask what you can do, and even then say it in your own words, the parts that fit them first.",
    ...lines,
  ].join("\n");
}

/**
 * The same map for someone who has not signed in yet (lib/tensor-hello.ts): what a new account can
 * do straight away, and what comes with a paid plan.
 */
export function newcomerCapabilities(): { free: string[]; withPlan: string[] } {
  return {
    free: ABILITIES.filter((ability) => !ability.plan).map((ability) => ability.what),
    withPlan: ABILITIES.filter((ability) => ability.plan).map((ability) => ability.what),
  };
}

/** Shown again only after this long. */
const LESSON_REST_MS = 45 * 24 * 60 * 60_000;

/**
 * The next thing to show someone Tensor can do: something they have not used and were not shown
 * lately, what everyone can do before what needs a paid plan. Null when they know it all for now.
 */
export function nextLesson(usedTools: Iterable<string>, taught: Array<{ topic: string; taught_at: string }>, now = new Date()): { topic: string; what: string; plan: boolean } | null {
  const used = new Set(usedTools);
  const lately = new Set(taught.filter((one) => now.getTime() - Date.parse(one.taught_at) < LESSON_REST_MS).map((one) => one.topic));
  const open = ABILITIES.filter((ability) => ability.topic && !lately.has(ability.topic) && !ability.tools?.some((tool) => used.has(tool)));
  const next = open.find((ability) => !ability.plan) ?? open[0];
  return next ? { topic: next.topic!, what: next.what, plan: next.plan === true } : null;
}
