import { describe, expect, it } from "vitest";
import { readQuestions, withActionNotes } from "../tensor-chats";

describe("readQuestions", () => {
  it("keeps up to 10 questions with at least two distinct options each", () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ question: `Q${index}`, options: ["a", "b"] }));
    expect(readQuestions(many)).toHaveLength(10);
    expect(
      readQuestions([
        { question: "  What level?  ", options: ["Undergraduate", "Undergraduate", "Master's"], multiple: true },
        { question: "One option only", options: ["a"] },
        { question: "", options: ["a", "b"] },
        "not a question",
      ]),
    ).toEqual([{ question: "What level?", options: ["Undergraduate", "Master's"], multiple: true }]);
    expect(readQuestions("nope")).toEqual([]);
  });
});

describe("the note after asking", () => {
  it("tells Tensor its questions were asked and the next message is the answers", () => {
    const traces = new Map([
      [
        "a1",
        [
          {
            type: "action" as const,
            name: "ask_questions" as const,
            status: "done" as const,
            input: { questions: JSON.stringify([{ question: "What level?", options: ["UG", "PG"], multiple: false }]) },
          },
        ],
      ],
    ]);
    const told = withActionNotes(
      [
        { id: "u1", role: "user", content: "Research teen sleep" },
        { id: "a1", role: "assistant", content: "" },
        { id: "u2", role: "user", content: "What level? Undergraduate" },
      ],
      traces,
      false,
    );
    expect(told[2].content).toContain('asked them a question in a card ("What level?" to pick from: UG / PG)');
    expect(told[2].content).toContain("when their message below answers, carry on");
  });
});
