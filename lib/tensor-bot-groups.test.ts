import { describe, expect, it } from "vitest";
import { answeredThisRound, groupContext, groupInstructions, mentioned, repliedTo, type Group } from "@/lib/tensor-bot-groups";
import type { Bot } from "@/lib/tensor-bots";

const group: Group = {
  id: "g",
  name: "Nigeria team",
  chatId: "c",
  updatedAt: "",
  members: [
    { id: "eve", name: "Eve", role: "Designer", avatar: null, kind: "bot" },
    { id: "gen", name: "Gen", role: "Engineer", avatar: null, kind: "bot" },
  ],
};

describe("groups of bots", () => {
  it("shows a bot its own words as its answers and the others' with their names", () => {
    const seen = groupContext(
      [
        { role: "user", content: "Eve and Gen, sort out the landing page", status: "complete" },
        { role: "assistant", content: "I'll take the hero.", status: "complete", bot_id: "eve" },
        { role: "assistant", content: "Payments are mine.", status: "complete", bot_id: "gen" },
      ],
      group,
      "gen",
    );
    expect(seen).toEqual([
      { role: "user", content: "Eve and Gen, sort out the landing page", status: "complete" },
      { role: "user", content: "[Eve, in the group:] I'll take the hero.", status: "complete" },
      { role: "assistant", content: "Payments are mine.", status: "complete" },
    ]);
  });

  it("tells a bot where it is, with whom, by their owner's name, and who has answered already", () => {
    const first = groupInstructions(group, { id: "eve", name: "Eve" } as Bot, { owner: "Bola" });
    expect(first).toContain("Gen (Engineer)");
    expect(first).not.toContain("Eve (Designer)");
    expect(first).toContain("Their name is Bola");
    expect(first).toMatch(/first to answer/);
    const after = groupInstructions(group, { id: "gen", name: "Gen" } as Bot, { owner: "Bola", answered: [{ name: "Eve", text: "Hey. What are we doing?" }] });
    expect(after).toContain('Eve: "Hey. What are we doing?"');
    expect(after).toMatch(/Never say again what they said/);
  });

  it("finds the others' answers to the last thing said, not its own or earlier ones", () => {
    const history = [
      { role: "user", content: "Hi", bot_id: null },
      { role: "assistant", content: "Old", bot_id: "eve" },
      { role: "user", content: "Hey everyone", bot_id: null },
      { role: "assistant", content: "Hey. What are we doing?", bot_id: "eve" },
      { role: "assistant", content: "Mine", bot_id: "gen" },
    ];
    expect(answeredThisRound(history, group, "gen")).toEqual([{ name: "Eve", text: "Hey. What are we doing?" }]);
  });

  it("answers those @'d, in the order written, and everyone for @all", () => {
    expect(mentioned(group, "@gen then @Eve, check this")).toEqual(["gen", "eve"]);
    expect(mentioned(group, "@all thoughts?")).toEqual(["eve", "gen"]);
    expect(mentioned(group, "Eve and Gen, sort it out")).toBeNull();
    expect(mentioned(group, "mail me at bola@eve.com")).toBeNull();
  });

  it("answers a reply with the bot whose message it quotes", () => {
    const recent = [
      { role: "user" as const, content: "Hey everyone", bot_id: null },
      { role: "assistant" as const, content: "Hey. What are we doing?", bot_id: "eve" },
      { role: "assistant" as const, content: "Morning. What do you need?", bot_id: "gen" },
    ];
    expect(repliedTo(group, "> Hey. What are we doing?\n\nOkay so we want to plan", recent)).toBe("eve");
    expect(repliedTo(group, "Okay so we want to plan", recent)).toBeNull();
    expect(repliedTo(group, "> Something nobody said\n\nhm", recent)).toBeNull();
  });
});
