import { describe, expect, it } from "vitest";

import {
  asReaction,
  onlyThanks,
  REACTIONS,
  readTriage,
  threadLines,
  triageMessages,
  turnReactions,
} from "@/lib/tensor-quality-reactions";

describe("Tensor reacting in Quality threads", () => {
  it("has twenty reactions to choose from, all different", () => {
    expect(REACTIONS).toHaveLength(20);
    expect(new Set(REACTIONS).size).toBe(20);
  });

  it("reads the helper's answer, and treats anything unclear as work", () => {
    expect(readTriage("REACT 😂")).toEqual({ emoji: "😂", kind: "react" });
    expect(readTriage("Thinking...\nREACT ❤")).toEqual({ emoji: "❤️", kind: "react" });
    expect(readTriage("REACT 🦄")).toEqual({ ack: null, kind: "work" });
    expect(readTriage("WORK")).toEqual({ ack: null, kind: "work" });
    expect(readTriage("NONE")).toEqual({ kind: "nothing" });
    expect(readTriage("TALK")).toEqual({ kind: "talk" });
    expect(readTriage("")).toEqual({ ack: null, kind: "work" });
    expect(readTriage(null)).toEqual({ ack: null, kind: "work" });
    // Work comes with Tensor's own first line for that request, read as one short sentence.
    expect(readTriage('WORK "Moving the intro up now."')).toEqual({ ack: "Moving the intro up now.", kind: "work" });
    expect(readTriage("WORK: Looking into why the form won't send.")).toEqual({ ack: "Looking into why the form won't send.", kind: "work" });
    expect(readTriage(`WORK ${"x".repeat(200)}`)).toEqual({ ack: null, kind: "work" });
    expect(asReaction("🫡")).toBe("🫡");
  });

  it("tells the helper the thread, the comment, and what to vary from", () => {
    const [system, user] = triageMessages({
      author: "Ada",
      comment: "haha nice",
      recent: ["😂", "😂", "🎉"],
      thread: [{ said: "Centred it.", who: "Tensor (you)" }],
    });
    expect(system.content).toContain(REACTIONS.join(" "));
    expect(system.content).toContain("You recently reacted with 😂 🎉");
    expect(system.content).toContain("TALK");
    expect(system.content).toContain("Never a stock phrase");
    expect(user.content).toContain("Tensor (you): Centred it.");
    expect(user.content).toContain("New comment from Ada:\nhaha nice");
  });

  it("reads a thread from Quality defensively", () => {
    const thread = {
      comments: [
        { author: { name: "Ada", type: "member" }, content: "<p>Centre this</p>" },
        { author: { name: "Tensor", type: "partner" }, content: "<p>Done.</p>" },
        { content: 42 },
      ],
      id: "th_1",
    };
    const plain = (html: string) => html.replace(/<[^>]+>/g, "");
    expect(threadLines(thread, plain)).toEqual([
      { said: "Centre this", who: "Ada" },
      { said: "Done.", who: "Tensor (you)" },
    ]);
    expect(threadLines({ thread }, plain)).toHaveLength(2);
    expect(threadLines(null, plain)).toEqual([]);
  });

  it("reads the reactions a turn chose, keeping only Tensor's twenty", () => {
    expect(turnReactions("THREAD th_1 | done | ok\nREACT c_1 | 🎉\nREACT c_2 | 🦄\nREACT c_3|🙏")).toEqual([
      { commentId: "c_1", emoji: "🎉" },
      { commentId: "c_3", emoji: "🙏" },
    ]);
  });

  it("falls back to a thanks check when no helper answers", () => {
    expect(onlyThanks("thank you so much")).toBe(true);
    expect(onlyThanks("Perfect, thanks Tensor 🙌")).toBe(true);
    expect(onlyThanks("🙏")).toBe(true);
    expect(onlyThanks("thanks, now make the header red")).toBe(false);
    // Agreeing and signing off count as well, as people really write them.
    for (const said of ["okay", "Alright", "all right", "bet", "ok bet", "sounds good", "say less", "Thank you so much!", "aight thanks bro", "got it 👍"]) {
      expect(onlyThanks(said), said).toBe(true);
    }
    // An answer to something Tensor asked is not chatter.
    for (const said of ["yes", "sure", "done", "ok make it blue"]) expect(onlyThanks(said), said).toBe(false);
  });
});
