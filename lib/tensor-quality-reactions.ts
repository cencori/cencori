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

/**
 * What to do with a comment: react to it; answer it in a turn (talk: a greeting or a question, so
 * nothing is said before the answer); do something in a turn (work, with the line Tensor says first
 * so they know it is on it, written for that request, or null when the helper gave none); or leave
 * it be.
 */
export type Triage =
  | { kind: "react"; emoji: Reaction }
  | { kind: "talk" }
  | { kind: "work"; ack: string | null }
  | { kind: "nothing" };

/** What Tensor says before it starts work: one short line, never a stock phrase. */
export const ACK_MAX_CHARS = 160;

function readAck(text: string): string | null {
  const line = text.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "").replace(/\s+/g, " ").trim();
  if (!line || line.length > ACK_MAX_CHARS) return null;
  return line;
}

/** The helper's one-line answer, read safely: anything unclear is work with nothing said first. */
export function readTriage(answer: string | null): Triage {
  const line = (answer ?? "")
    .split("\n")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1) ?? "";
  const react = line.match(/^REACT\s+(.+)$/i);
  if (react) {
    const emoji = asReaction(react[1]);
    return emoji ? { emoji, kind: "react" } : { ack: null, kind: "work" };
  }
  if (/^NONE\b/i.test(line)) return { kind: "nothing" };
  if (/^TALK\b/i.test(line)) return { kind: "talk" };
  const work = line.match(/^WORK\b\s*[:|-]?\s*(.*)$/i);
  return { ack: work ? readAck(work[1]) : null, kind: "work" };
}

/**
 * A comment that only thanks, agrees or signs off ("thank you so much", "alright", "bet", "sounds
 * good"): the fallback when no helper answers.
 */
export function onlyThanks(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/@tensor\b/g, "")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return /\p{Extended_Pictographic}/u.test(text);
  return new RegExp(`^(?:(?:${ACKNOWLEDGEMENTS})(?: (?:${TAGS}))*\\s*)+$`).test(words);
}

/**
 * Words that only thank, agree or sign off, as people really write them. Not "yes", "sure" or
 * "done": those can answer something Tensor asked, which is work.
 */
const ACKNOWLEDGEMENTS = [
  "thanks?", "thank you", "thank u", "thanku", "thx", "tnx", "ty", "tysm", "cheers", "appreciate it", "much appreciated",
  "great", "perfect", "nice", "awesome", "amazing", "brilliant", "lovely", "love it", "love this", "beautiful", "sweet",
  "cool", "dope", "fire", "excellent", "fantastic", "superb", "neat", "solid", "legend", "goat",
  "looks good", "looks great", "looks perfect", "lgtm", "good job", "great job", "well done", "nice one", "nice work", "great work",
  "ok", "okay", "okey", "k", "kk", "okk", "alright", "all right", "aight", "ight", "bet",
  "got it", "gotcha", "noted", "understood", "roger", "roger that", "copy", "copy that", "word", "say less", "fair",
  "sounds good", "sounds great", "works", "works for me", "that works", "all good", "no worries", "no problem", "np",
  "makes sense", "facts", "lol", "lmao", "haha", "hahaha",
].join("|");
const TAGS = ["so much", "a lot", "again", "very much", "tensor", "man", "mate", "bro", "boss", "chief", "fam", "g", "then", "now"].join("|");

export type ThreadLine = { who: string; said: string; /** Quality's id for the comment; Tensor's own replies carry the id Tensor chose. */ id?: string };

/** The helper's question: the thread so far, the new comment, and what Tensor reacted with lately. */
export function triageMessages(input: { comment: string; author: string | null; thread: ThreadLine[]; recent: string[] }) {
  const recent = [...new Set(input.recent)].slice(0, 8);
  return [
    {
      content: [
        "You are Tensor, an AI teammate that builds and fixes this team's web app. Someone left a comment in a feedback thread on the live site.",
        "Decide what a good teammate would do, and answer with exactly one line:",
        "REACT <emoji> - the comment needs no reply and no change: a thanks in any form (\"thank you so much\", \"appreciate it\"), praise, a joke, an agreement or sign-off (\"ok\", \"okay\", \"alright\", \"bet\", \"got it\", \"sounds good\", \"say less\", \"cool\"), however it is spelled. But when your last message in the thread asked them something, a \"yes\", \"ok\" or \"go ahead\" is their answer: that is WORK. Pick the one emoji that best fits its tone and words, from: " +
          REACTIONS.join(" "),
        "TALK - it is a greeting, a question, or conversation that you answer in words, with nothing to change on the site.",
        "WORK <line> - it asks for a change to the site or reports a problem to fix, or you are not sure. <line> is what you say in the thread right away, before you start, so they know you have it: one short sentence in your own voice that names what you are about to do, the way a teammate would (\"Moving the intro up now.\", \"Looking into why the form won't send.\"). Never a stock phrase like \"On it\" or \"I acknowledge your request\", no greeting, no promise of when, no emoji. Write it in the comment's language.",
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
    const id = typeof comment.id === "string" ? comment.id : undefined;
    lines.push({ said: content.replace(/\s+/g, " ").slice(0, 400), who, ...(id ? { id } : {}) });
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

/**
 * The helper's question when one thread got several requests at once: the first lines written for
 * each, to be said as one, so the thread gets one acknowledgement for the burst and not one each.
 */
export function ackMergeMessages(acks: string[]) {
  return [
    {
      content: [
        "You are Tensor, an AI teammate that builds and fixes this team's web app. Someone just sent several requests in one comment thread on the live site, and you are about to start on them.",
        "Below are the short lines you would say for each one. Say them as one short message, the way a teammate would in a chat: name each thing, briefly, in one or two sentences. No greeting, no promise of when, no emoji, never a stock phrase like \"On it\". Keep their language.",
        "Answer with the message only.",
      ].join("\n"),
      role: "system" as const,
    },
    { content: acks.map((ack) => `- ${ack}`).join("\n"), role: "user" as const },
  ];
}

/** The helper's merged acknowledgement, or the lines joined when it gave none. */
export function readMergedAck(answer: string | null, acks: string[]): string {
  const said = (answer ?? "").replace(/\s+/g, " ").trim().replace(/^["']|["']$/g, "");
  if (said && said.length <= ACK_MAX_CHARS * 2) return said;
  return acks.join(" ");
}
