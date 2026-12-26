import "server-only";

import { createHash } from "node:crypto";
import OpenAI from "openai";
import { getCache, saveCache } from "@/lib/cache";
import { safeProviderFetch } from "@/lib/security/outbound-url";
import { newcomerCapabilities } from "@/lib/tensor-capabilities";
import { checkCustomRateLimit } from "@/lib/rate-limit";
import { noDashes, noDashesStreaming } from "@/lib/tensor-no-dashes";

/*
 * "What can you do?", asked on tensorade.app before signing in: the one question Tensor answers
 * for anybody. Tensor writes the answer as they watch (streamHello), afresh for each of them, with
 * no scripted lines. The question is fixed, so there is nothing to abuse, and Soltura 4 (Ordina's
 * conversation model) is free to Cencori, so a visitor costs nothing.
 *
 * An answer is also written and kept each day (tensorHello), with the things to ask next: it is
 * what a visitor gets when a live one cannot be written. Maximo writes that one when Soltura
 * cannot. Soltura writes prose whatever format it is asked for (JSON mode included, 2026-12-23),
 * so the answer and the things to ask next are two calls, each read as plain text.
 */

export const HELLO_QUESTION = "What can you do?";
const MODELS = ["soltura-4", "maximo-atlas-1.5"];
const GATEWAY_BASE_URL = process.env.CENCORI_GATEWAY_URL || "https://api.cencori.com/v1";
/** Soltura's most. Maximo thinks first, inside the same budget. */
const MAX_TOKENS = 2_048;
const DAY_SECONDS = 26 * 60 * 60;
/** The last good answer, for a day when no model can write one. */
const LAST_KEY = "tensor:hello:last";
const LAST_SECONDS = 30 * 24 * 60 * 60;
/** After a failure, how long before a visitor's question tries the models again. */
const RETRY_AFTER_MS = 60_000;
/** Answers written live in a minute, for everyone together; past it, visitors get the kept one. */
const LIVE_PER_MINUTE = 30;

export type Hello = { answer: string; suggestions: string[] };

function whoAndWhat(): string[] {
  const { free, withPlan } = newcomerCapabilities();
  return [
    "You are Tensor, a personal AI for doing real work, made by Cencori. Someone who has never used you is on your website, not signed in, and asks what you can do.",
    "",
    "What a new, free account can do with you straight away:",
    ...free.map((what) => `- ${what}`),
    "",
    "What comes with a paid plan:",
    ...withPlan.map((what) => `- ${what}`),
    "",
  ];
}

/** What the abilities come to, for the people they are for. Only what they really allow. */
const USES = [
  "Their day: a morning brief of calendar, email and news; planning the day or week; booking and moving meetings; reminders; a nudge before things; following up on what they are waiting for.",
  "Communication: sorting the inbox, finding what needs an answer, drafting and sending replies once they say so, following up, catching up on Slack; they can text you on WhatsApp and you answer there.",
  "Food and errands: finding somewhere to eat, ordering food through Chowdeck (they approve the order first), shopping lists, meal plans, comparing prices, gift ideas.",
  "Starting a business: testing an idea, sizing up a market and competitors, a name, a business plan, pricing, a pitch, a launch plan. (Paid: the website, online store or booking page, live.)",
  "Running a company: proposals, invoices, contracts to review, job posts and interview questions, meeting notes and agendas, weekly updates, sales follow-ups, customer replies, checking sales in Paystack, trackers in sheets, issues in Linear or GitHub, records in HubSpot or Notion.",
  "Marketing: a content calendar, posts and captions, newsletters, ads copy, product descriptions, a campaign plan.",
  "Building (paid): websites, web apps, stores, dashboards, internal tools, games; changing and fixing them; publishing with a link, with sign-in and a database.",
  "On the web (paid): filling in and sending forms, applying for jobs with their CV, registering, booking; they do passwords and payments themselves.",
  "Students: explaining hard topics simply, study plans and timetables, turning notes or a PDF into summaries, flashcards and practice questions, essay feedback, exam practice, scholarship and school applications, citations.",
  "Careers: CV and cover letter, finding openings, interview practice, asking for a raise, learning a skill step by step.",
  "Research: live news, prices and facts with sources, comparing products, reading long documents, thinking through a decision. (Paid: deep research reports.)",
  "Money and numbers: budgets, expense trackers, savings goals, invoices, formulas and totals in spreadsheets, explaining financial terms.",
  "Life and family: trips and itineraries, events and guest lists, routines for sleep, exercise and food, birthdays and what people like, difficult conversations, translating and practising a language, a listening ear.",
  "Always there: one memory across phone, web and computer; talking out loud; working in the background; checking in first; doing a task every day, week or month.",
];

export function helloPrompt(): string {
  return [
    ...whoAndWhat(),
    "What people use you for, from those abilities (the ones that need the paid list are marked):",
    ...USES.map((use) => `- ${use}`),
    "",
    "Those lists are notes for you: everything you say must rest on them, in your own words, never their wording, and never tool names. Do not claim anything else: you do not make phone calls, move money by yourself, make pictures or videos on their own, or draw charts.",
    "",
    "They should come away seeing the whole of what you can do for someone, whoever they are. Open with one or two sentences of your own. Then nine or ten sections, each a Markdown heading (###) of two to four words and four or five bullets under it. Between them cover: running their day; email, messages and their apps; food and errands; starting and running a business; building websites and apps; getting things done on the web; writing and documents; studying and learning; research and decisions; money and numbers; life, family and travel; remembering things and checking in first. Each bullet is one concrete thing you do, starting with a verb, under 14 words, such as a person would recognise from their own week; no two alike. After the sections, one plain sentence saying what comes with a paid plan, naming all three every time: building and publishing, working on websites in a browser, and deep research. Say the rest is free to start with only in that same sentence, after all three. Then one short closing sentence inviting them to say what is on their plate.",
    "",
    "Between 480 and 620 words. Warm, direct, sure of yourself. No emoji, no em dashes, no links, no bold, no question at the end.",
  ].join("\n");
}

export function suggestionsPrompt(): string {
  return [
    ...whoAndWhat(),
    "You have just answered. Now write five things they could ask you next, the best first, each exactly as they would type it to you, for a button they can press. Each under 50 characters, a whole request that you could start on at once: nothing with a file, a link or an account to connect, no blanks to fill in, nothing you would have to ask about first, and nothing about you or what you can do. Make them different kinds of work, and only from what a free account can do. Reply with the five lines only: no numbers, no bullets, no quotes.",
  ].join("\n");
}

const withoutThinking = (raw: string) => raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim();

/** The answer, if what the model sent back is one that can be shown. */
export function parseAnswer(raw: string): string | null {
  const text = noDashes(withoutThinking(raw));
  if (text.length < 80 || text.length > 9_000 || /^[{[`]/.test(text)) return null;
  // A line straight after a list belongs to its last bullet in Markdown: a blank line sets it apart.
  return text.replace(/^([-*] .*)\n(?=[^\s*#-])/gm, "$1\n\n");
}

/** The things to ask next, one to a line: the first three that are worth a button. */
export function parseSuggestions(raw: string): string[] | null {
  const asks = withoutThinking(raw)
    .split("\n")
    .map((line) => noDashes(line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^["“']+|["”']+$/g, "").trim()))
    .filter((line) => line.length >= 8 && line.length <= 70 && !line.endsWith(":") && !/^(what|who|how)\b.*\byou\b/i.test(line));
  const three = [...new Set(asks)].slice(0, 3);
  return three.length === 3 ? three : null;
}

/** One question to the models, the first good reply winning. */
async function ask<T>(gateway: OpenAI, system: string, user: string, read: (raw: string) => T | null): Promise<T | null> {
  for (const model of MODELS) {
    try {
      const completion = await gateway.chat.completions.create({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: MAX_TOKENS,
      });
      const good = read(completion.choices[0]?.message?.content ?? "");
      if (good) return good;
      console.error("[Tensor Hello] A reply that cannot be shown, from", model);
    } catch (error) {
      console.error("[Tensor Hello] The call failed on", model, error);
    }
  }
  return null;
}

async function write(): Promise<Hello | null> {
  const apiKey = process.env.CENCORI_COPILOT_API_KEY;
  if (!apiKey) return null;
  const gateway = new OpenAI({ apiKey, baseURL: GATEWAY_BASE_URL, fetch: safeProviderFetch, timeout: 50_000, maxRetries: 0 });
  const [answer, suggestions] = await Promise.all([
    ask(gateway, helloPrompt(), HELLO_QUESTION, parseAnswer),
    ask(gateway, suggestionsPrompt(), "The five things to ask next.", parseSuggestions),
  ]);
  // The answer stands without them.
  return answer ? { answer, suggestions: suggestions ?? [] } : null;
}

/** Kept by the day and by what the prompt says, so a new ability is told of at once. */
function todayKey(now: Date): string {
  const version = createHash("sha256").update(helloPrompt() + suggestionsPrompt()).digest("hex").slice(0, 12);
  return `tensor:hello:${now.toISOString().slice(0, 10)}:${version}`;
}

let kept: { key: string; hello: Hello } | null = null;
let writing: Promise<Hello | null> | null = null;
let failedAt = 0;

/** Today's answer; the last good one when today's cannot be written; null when there is none. */
export async function tensorHello(now: Date = new Date()): Promise<Hello | null> {
  const key = todayKey(now);
  if (kept?.key === key) return kept.hello;
  const cached = (await getCache(key)) as Hello | null;
  if (cached?.answer) {
    kept = { key, hello: cached };
    return cached;
  }
  if (now.getTime() - failedAt >= RETRY_AFTER_MS) {
    // Everyone asking while it is being written waits for the same one.
    writing ??= write().finally(() => {
      writing = null;
    });
    const hello = await writing;
    if (hello) {
      kept = { key, hello };
      await Promise.all([saveCache(key, hello, DAY_SECONDS), saveCache(LAST_KEY, hello, LAST_SECONDS)]);
      return hello;
    }
    failedAt = now.getTime();
  }
  return kept?.hello ?? ((await getCache(LAST_KEY)) as Hello | null);
}

/** What a visitor's answer is sent as: words as they come, a fresh start, and what to ask next. */
export type HelloEvent = { text: string } | { reset: true } | { suggestions: string[] };

/** The model's words as they come, without em dashes. What a dash may still follow is held back. */
async function* liveAnswer(signal: AbortSignal): AsyncGenerator<string> {
  const apiKey = process.env.CENCORI_COPILOT_API_KEY;
  if (!apiKey) throw new Error("Not configured");
  const gateway = new OpenAI({ apiKey, baseURL: GATEWAY_BASE_URL, fetch: safeProviderFetch, timeout: 20_000, maxRetries: 0 });
  const stream = await gateway.chat.completions.create(
    {
      model: MODELS[0],
      messages: [
        { role: "system", content: helloPrompt() },
        { role: "user", content: HELLO_QUESTION },
      ],
      max_tokens: MAX_TOKENS,
      stream: true,
    },
    { signal },
  );
  let said = "";
  let held = "";
  for await (const chunk of stream) {
    held += chunk.choices[0]?.delta?.content ?? "";
    const ready = held.replace(/[ \t\u2013\u2014]+$/, "");
    if (!ready) continue;
    held = held.slice(ready.length);
    const piece = noDashesStreaming(ready, said);
    said += piece;
    yield piece;
  }
  if (said.length < 400) throw new Error("The answer stopped short");
}

/**
 * The answer for one visitor, written as they watch; the kept one when it cannot be, in place of
 * whatever had been written. Nothing at all when there is neither.
 */
export async function* streamHello(signal: AbortSignal): AsyncGenerator<HelloEvent> {
  // The kept answer, and what to ask next, made ready meanwhile.
  const kept = tensorHello().catch(() => null);
  let said = false;
  let whole = false;
  try {
    const { allowed } = await checkCustomRateLimit("tensor:hello:live", LIVE_PER_MINUTE, 60);
    if (allowed) {
      for await (const text of liveAnswer(signal)) {
        said = true;
        yield { text };
      }
      whole = true;
    }
  } catch (error) {
    if (signal.aborted) return;
    console.error("[Tensor Hello] The live answer failed", error);
  }
  const hello = await kept;
  if (!whole && hello) {
    if (said) yield { reset: true };
    yield { text: hello.answer };
  }
  if ((whole || hello) && hello?.suggestions.length) yield { suggestions: hello.suggestions };
}
