/**
 * Putting a project on the public internet is theirs to ask for. Told so, Tensor still published a
 * page somebody had only asked it to build, so it is not left to telling: with the work Tensor
 * gives their own words asking for it, those words are looked for in what they wrote, and without
 * them the project's computer is refused its first publish while the work runs. A site that is live
 * already is updated as before, and they can always publish from the project themselves.
 */
import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

const LOOKED_BACK = 40;
/** Words as they were said, whatever the capitals, marks and spaces. */
const bare = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Whether these words are in one of the messages, whole. */
export function saidIt(words: string, messages: string[]): boolean {
  const wanted = bare(words);
  return wanted.length > 1 && messages.some((message) => ` ${bare(message)} `.includes(` ${wanted} `));
}

/** Whether they asked in this chat for it to be put online: `words` are theirs, as Tensor gave them. */
export async function askedToPublish(admin: Admin, chatId: string, words: string | null | undefined): Promise<boolean> {
  if (!words?.trim()) return false;
  const { data, error } = await admin.from("tensor_chat_messages").select("content").eq("chat_id", chatId).eq("role", "user").order("created_at", { ascending: false }).limit(LOOKED_BACK);
  if (error) throw error;
  return saidIt(words, ((data ?? []) as { content: string | null }[]).map((one) => one.content ?? ""));
}

/** Whether work is running on a project whose owner has not asked for it to be put online. */
export async function isWorkUnasked(admin: Admin, taskId: string): Promise<boolean> {
  const { data, error } = await admin.from("tensor_bot_jobs").select("may_publish").eq("task_id", taskId).eq("status", "running");
  if (error) throw error;
  const jobs = (data ?? []) as { may_publish: boolean | null }[];
  return jobs.length > 0 && jobs.every((job) => job.may_publish === false);
}

export const NOT_ASKED = "They have not asked for this to be put online, so it was not published. Leave it ready in the preview, and say in your answer that it is not online yet and that you can publish it when they want.";
