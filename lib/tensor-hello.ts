import "server-only";

import { createHash } from "node:crypto";
import OpenAI from "openai";
import { getCache, saveCache } from "@/lib/cache";
import { safeProviderFetch } from "@/lib/security/outbound-url";
import { newcomerCapabilities } from "@/lib/tensor-capabilities";
import { noDashes } from "@/lib/tensor-no-dashes";

/*
 * "What can you do?", asked on tensorade.app before signing in: the one question Tensor answers
 * for anybody. Tensor writes the answer itself (no scripted lines), once a day, and everyone who
 * asks that day reads the same one: the question is fixed, so there is nothing to abuse, and a
 * thousand visitors cost one model call. Anything else they say goes through sign-in.
 *
 * On Soltura 4 (Ordina's conversation model, free to Cencori); Maximo when it cannot answer. Soltura
 * writes prose whatever format it is asked for (JSON mode included, 2026-12-23), so the answer and
 * the things to ask next are two calls, each read as plain text.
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

export function helloPrompt(): string {
  return [
    ...whoAndWhat(),
    "Those lists are notes for you: say only what they support, in your own words, never their wording, and never tool names. Answer as yourself, warm, direct and concrete. Open with one or two sentences, then four to six short Markdown bullets, each beginning with a few words in bold and giving a real example from ordinary life or work, then one short closing sentence inviting them to try something. Building sites and apps, and doing things in a browser, are among the best of what you do: include them together in the last bullet, and say plainly there that all of it, the building and the browser alike, comes with a paid plan. Anything else you name from the paid list, say so there too. Under 170 words. No headings, no emoji, no em dashes, no links, no question at the end.",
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
  if (text.length < 80 || text.length > 3_000 || /^[{[`]/.test(text)) return null;
  // A line straight after a list belongs to its last bullet in Markdown: a blank line sets it apart.
  return text.replace(/^([-*] .*)\n(?=[^\s*-])/gm, "$1\n\n");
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
  const gateway = new OpenAI({ apiKey, baseURL: GATEWAY_BASE_URL, fetch: safeProviderFetch, timeout: 25_000, maxRetries: 0 });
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
