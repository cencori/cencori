import "server-only";

import OpenAI from "openai";
import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/**
 * A message to a customer that no conversation turn is writing (a payment came in, a deposit
 * confirmed the booking, a held slot was let go, a reminder, something sent that could not be
 * read), written by the model as the business's assistant, in its own words, from the facts:
 * never a sentence fixed in code. The fixed `fallback` is sent only when the model cannot be
 * reached, so the customer is still told.
 */
export async function wordsForCustomer(
  db: Admin,
  input: {
    projectId: string;
    /** What has to be said, as an instruction ("tell them their payment came in"). */
    say: string;
    /** What the message rests on: amounts, times, the service, their name. */
    facts: Record<string, unknown>;
    /** Sent instead only when the model cannot be reached. */
    fallback: string;
  },
): Promise<string> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) return input.fallback;
  try {
    const [{ data: project }, { data: agent }] = await Promise.all([
      db.from("projects").select("name").eq("id", input.projectId).maybeSingle(),
      db.from("agents").select("name").eq("project_id", input.projectId).order("created_at", { ascending: true }).limit(1).maybeSingle(),
    ]);
    const business = (project?.name as string | undefined) ?? "the business";
    const name = (agent?.name as string | undefined) ?? "the assistant";
    const client = new OpenAI({ apiKey, baseURL: "https://api.deepseek.com", timeout: 15_000, maxRetries: 1 });
    const completion = await client.chat.completions.create({
      model: "deepseek-flash",
      temperature: 0.7,
      max_tokens: 200,
      reasoning_effort: "none" as OpenAI.ReasoningEffort,
      messages: [
        {
          role: "system",
          content: [
            `You are ${name}, ${business}'s assistant, texting one of its customers on WhatsApp.`,
            `Write the one message that does this: ${input.say}`,
            "Use only the facts given; never add a price, a time or a promise that is not there. Short, warm and plain, as a good member of staff would text: one to three sentences, no headings, no sign-off. Use their first name if you have it. Write only the message.",
          ].join("\n"),
        },
        { role: "user", content: JSON.stringify(input.facts) },
      ],
    });
    const text = completion.choices[0]?.message?.content?.trim() ?? "";
    return text && text.length <= 700 ? text : input.fallback;
  } catch (error) {
    console.error("[customer-words] model failed, sending the fallback", error instanceof Error ? error.message : error);
    return input.fallback;
  }
}
