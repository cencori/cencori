/**
 * Tensor reacting in Quality threads, as a teammate would in a chat: a thanks, a joke or an "ok"
 * gets an emoji that fits it, not a reply, and not a turn that wakes the project.
 *
 * Which one is chosen by the cheap helper model (lib/tensor-helper-call.ts), from the comment, the
 * thread so far and what Tensor reacted with lately in the project, so it varies. A turn can react
 * too, to the comments it was given (`REACT comment id | emoji` at the end of its answer). Both
 * pick from the same twenty.
 */

/** Everything Tensor may react with. */
export const REACTIONS = [
  "👍", "❤️", "🙏", "🎉", "😂", "🔥", "👀", "✅", "🙌", "💯",
  "😅", "🤝", "👏", "😊", "🚀", "💪", "🤔", "✨", "😮", "🫡",
] as const;

export type Reaction = (typeof REACTIONS)[number];

/** A comment longer than this is never only chatter: it goes to a turn without asking. */
export const CHATTER_MAX_CHARS = 280;

/** The emoji in a piece of text, if it is one of Tensor's (variation selectors forgiven). */
export function asReaction(text: string): Reaction | null {
  const bare = (value: string) => value.replace(/️/g, "");
  const wanted = bare(text.trim());
  return REACTIONS.find((emoji) => bare(emoji) === wanted) ?? null;
}

/** What to do with a short comment: react to it, take it up in a turn, or leave it be. */
export type Triage = { kind: "react"; emoji: Reaction } | { kind: "work" } | { kind: "nothing" };

/** The helper's one-line answer, read safely: anything unclear is work. */
export function readTriage(answer: string | null): Triage {
  const line = (answer ?? "")
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1) ?? "";
  const react = line.match(/^REACT\s+(.+)$/i);
  if (react) {
    const emoji = asReaction(react[1]);
    return emoji ? { emoji, kind: "react" } : { kind: "work" };
  }
  if (/^NONE\b/i.test(line)) return { kind: "nothing" };
  return { kind: "work" };
}

/** A comment that only says thanks, or that it looks good: the fallback when no helper answers. */
export function onlyThanks(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/@tensor\b/g, "")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return /\p{Extended_Pictographic}/u.test(text);
  return /^(?:(?:thanks?|thank you|thx|ty|cheers|great|perfect|nice|awesome|amazing|brilliant|lovely|love it|looks good|looks great|lgtm|good job|great job|well done|nice one|ok|okay)(?: (?:so much|a lot|again|tensor|man|mate|bro|boss))*\s*)+$/.test(words);
}

export type ThreadLine = { who: string; said: string };

/** The helper's question: the thread so far, the new comment, and what Tensor reacted with lately. */
export function triageMessages(input: { comment: string; author: string | null; thread: ThreadLine[]; recent: string[] }) {
  const recent = [...new Set(input.recent)].slice(0, 8);
  return [
    {
      content: [
        "You are Tensor, an AI teammate that builds and fixes this team's web app. Someone left a comment in a feedback thread on the live site.",
        "Decide what a good teammate would do, and answer with exactly one line:",
        "REACT <emoji> - the comment needs no reply and no change: a thanks, praise, a joke, an acknowledgement like \"ok\" or \"got it\". Pick the one emoji that best fits its tone and words, from: " +
          REACTIONS.join(" "),
        "WORK - it asks for a change, asks a question (even a small one), reports a problem, or you are not sure.",
        "NONE - it is clearly not meant for you and needs nothing.",
        recent.length > 0
          ? `You recently reacted with ${recent.join(" ")} in this project. Vary: pick another unless one of those is clearly the best fit.`
          : "",
        "Answer with the line only.",
      ]
        .filter(Boolean)
        .join("\n"),
      role: "system" as const,
    },
    {
      content: [
        input.thread.length > 0 ? `The thread so far:\n${input.thread.map((line) => `${line.who}: ${line.said}`).join("\n")}\n` : "",
        `New comment${input.author ? ` from ${input.author}` : ""}:\n${input.comment}`,
      ]
        .filter(Boolean)
        .join("\n"),
      role: "user" as const,
    },
  ];
}

/** The last few comments of a thread as Quality returns it, read defensively: its shape may grow. */
export function threadLines(thread: unknown, plain: (html: string) => string, limit = 8): ThreadLine[] {
  const root = thread && typeof thread === "object" ? (thread as Record<string, unknown>) : {};
  const inner = root.thread && typeof root.thread === "object" ? (root.thread as Record<string, unknown>) : root;
  const comments = Array.isArray(inner.comments) ? inner.comments : Array.isArray(root.comments) ? root.comments : [];
  const lines: ThreadLine[] = [];
  for (const comment of comments as Array<Record<string, unknown>>) {
    const content = typeof comment?.content === "string" ? plain(comment.content) : "";
    if (!content) continue;
    const author = comment.author && typeof comment.author === "object" ? (comment.author as Record<string, unknown>) : {};
    const who = author.type === "partner" ? "Tensor (you)" : typeof author.name === "string" && author.name ? author.name : "Someone";
    lines.push({ said: content.replace(/\s+/g, " ").slice(0, 400), who });
  }
  return lines.slice(-limit);
}

/** `REACT <comment id> | <emoji>` lines at the end of a turn's answer: the reactions it chose. */
export function turnReactions(words: string | null): Array<{ commentId: string; emoji: Reaction }> {
  const found: Array<{ commentId: string; emoji: Reaction }> = [];
  for (const line of (words ?? "").split("\n")) {
    const match = line.trim().match(/^REACT\s+(\S+)\s*\|\s*(.+)$/i);
    const emoji = match ? asReaction(match[2]) : null;
    if (match && emoji) found.push({ commentId: match[1], emoji });
  }
  return found;
}
