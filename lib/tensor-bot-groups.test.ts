import { describe, expect, it } from "vitest";
import { groupContext, groupInstructions, mentioned, type Group } from "@/lib/tensor-bot-groups";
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

  it("tells a bot who else is in the group and to answer only for its part", () => {
    const said = groupInstructions(group, { id: "eve", name: "Eve" } as Bot);
    expect(said).toContain("Gen (Engineer)");
    expect(said).not.toContain("Eve (Designer)");
    expect(said).toMatch(/only for your part/);
  });

  it("answers those @'d, in the order written, and everyone for @all", () => {
    expect(mentioned(group, "@gen then @Eve, check this")).toEqual(["gen", "eve"]);
    expect(mentioned(group, "@all thoughts?")).toEqual(["eve", "gen"]);
    expect(mentioned(group, "Eve and Gen, sort it out")).toBeNull();
    expect(mentioned(group, "mail me at bola@eve.com")).toBeNull();
  });
});
