import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { canWriteFreely, type Person } from "@/lib/studio/people";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * A business writing to many people at once on WhatsApp: news and offers to a group, or reminders
 * to people who owe it money. Each message is the model's own words for that person
 * (lib/studio/customer-words.ts). WhatsApp lets a business write freely only within 24 hours of a
 * person's last message; anyone else gets an approved template whose one free line the model
 * writes for them. News is never sent to anyone who replied STOP, and every news message says how
 * to stop. Always the owner's decision, checked before sending (lib/tensor-business.ts); capped,
 * and run in the background since a group takes minutes.
 *
 * Templates on Cencori's own WhatsApp account are paid for by Cencori, per message.
 */

/** News and offers, to people who have not written in 24 hours. */
export const NEWS_TEMPLATE = {
  name: "business_news_v1",
  language: "en",
  category: "MARKETING" as const,
  body: "Hi {{1}}, it's {{2}} from {{3}}. {{4}} Reply STOP to stop these messages.",
  example: ["Tolu", "Amanda", "Lekki Glow", "We're open on Boxing Day from 10am, with 20% off braids."],
};

/** A reminder of money owed, to people who have not written in 24 hours. */
export const OWED_TEMPLATE = {
  name: "payment_reminder_v1",
  language: "en",
  category: "UTILITY" as const,
  body: "Hi {{1}}, it's {{2}} from {{3}}. {{4}} Reply here if you have any questions.",
  example: ["Tolu", "Amanda", "Lekki Glow", "Your balance for INV-0012 (first term fees) is ₦80,000, due on 12 January."],
};

/** The most one send reaches; more is split by the owner into groups. */
export const MAX_PER_SEND = 300;
const PAUSE_MS = 150;

export type Recipient = { person: Pick<Person, "phone" | "name" | "last_wrote_at" | "opted_out_at">; facts?: Record<string, unknown> };

export type SendOutcome = { sent_free: number; sent_template: number; skipped_opted_out: number; failed: number; template_waiting: number; at: string };

/** Who gets what: written freely, by template, or skipped (stopped). */
export function plan(recipients: Recipient[], kind: "news" | "owed", now = Date.now()) {
  const reachable = recipients.filter((item) => !(kind === "news" && item.person.opted_out_at));
  return {
    total: recipients.length,
    free: reachable.filter((item) => canWriteFreely(item.person, now)).length,
    template: reachable.filter((item) => !canWriteFreely(item.person, now)).length,
    opted_out: recipients.length - reachable.length,
  };
}

async function channelFor(db: Admin, projectId: string) {
  const [{ getAgentChannel, channelAccessToken }, { decryptApiKey }, { data: agent }, { data: project }] = await Promise.all([
    import("@/lib/channels/whatsapp"),
    import("@/lib/encryption"),
    db.from("agents").select("id, name").eq("project_id", projectId).order("created_at", { ascending: true }).limit(1).maybeSingle(),
    db.from("projects").select("name, organization_id, organizations(name)").eq("id", projectId).maybeSingle(),
  ]);
  if (!agent) return null;
  const channel = await getAgentChannel(db, projectId, agent.id as string);
  if (!channel || !channel.metadata.enabled) return null;
  const organizationId = (project?.organization_id as string | undefined) ?? "";
  const token = channelAccessToken(channel, (value) => {
    try {
      return decryptApiKey(value, organizationId);
    } catch {
      return null;
    }
  });
  if (!token) return null;
  const org = project?.organizations as unknown as { name: string } | { name: string }[] | null;
  const business = (Array.isArray(org) ? org[0]?.name : org?.name) ?? (project?.name as string | undefined) ?? "the business";
  return { channel, token, agentName: (agent.name as string) || "the assistant", business };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const firstName = (name: string | null) => name?.split(/\s+/)[0]?.replace(/[^\p{L}\p{N}'-]/gu, "") || "there";

/**
 * Sends to everyone in turn, each in words written for them. `say` is what the message is to get
 * across; each recipient's facts (their balance, what they bought) go with it.
 */
export async function sendToPeople(
  db: Admin,
  projectId: string,
  input: { recipients: Recipient[]; kind: "news" | "owed"; say: string },
): Promise<SendOutcome | { error: string }> {
  const reached = await channelFor(db, projectId);
  if (!reached) return { error: "The business isn't on WhatsApp yet." };
  const { channel, token, agentName, business } = reached;
  const [{ sendText, ensureTemplate, sendTemplate }, { wordsForCustomer }] = await Promise.all([
    import("@/lib/channels/whatsapp"),
    import("@/lib/studio/customer-words"),
  ]);
  const template = input.kind === "news" ? NEWS_TEMPLATE : OWED_TEMPLATE;
  const outcome: SendOutcome = { sent_free: 0, sent_template: 0, skipped_opted_out: 0, failed: 0, template_waiting: 0, at: new Date().toISOString() };
  let templateStatus: string | null = null;
  for (const recipient of input.recipients.slice(0, MAX_PER_SEND)) {
    const { person } = recipient;
    if (input.kind === "news" && person.opted_out_at) {
      outcome.skipped_opted_out += 1;
      continue;
    }
    try {
      const facts = { name: firstName(person.name), ...(recipient.facts ?? {}) };
      if (canWriteFreely(person)) {
        const text = await wordsForCustomer(db, {
          projectId,
          say: `${input.say}${input.kind === "news" ? " Mention they can reply STOP to stop these messages." : ""}`,
          facts,
          fallback: "",
        });
        if (!text) {
          outcome.failed += 1;
          continue;
        }
        await sendText(channel, token, person.phone, text);
        outcome.sent_free += 1;
      } else {
        templateStatus ??= await ensureTemplate(channel, token, template).catch(() => "MISSING");
        if (templateStatus !== "APPROVED") {
          outcome.template_waiting += 1;
          continue;
        }
        // The template's one free line: written for them, one sentence, as WhatsApp allows in it.
        const line = await wordsForCustomer(db, {
          projectId,
          say: `${input.say} Write it as ONE sentence with no line breaks, under 250 characters; it goes into a message that already greets them by name and says who it is from${input.kind === "news" ? " and how to stop" : ""}.`,
          facts,
          fallback: "",
        });
        const value = line.replace(/\s+/g, " ").trim().slice(0, 300);
        if (!value) {
          outcome.failed += 1;
          continue;
        }
        await sendTemplate(channel, token, person.phone, template, [facts.name, agentName.slice(0, 60), business.slice(0, 60), value]);
        outcome.sent_template += 1;
      }
    } catch (error) {
      outcome.failed += 1;
      console.error("[broadcast] a message failed", error instanceof Error ? error.message : error);
    }
    await sleep(PAUSE_MS);
  }
  return outcome;
}
