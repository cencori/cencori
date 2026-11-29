import { describe, expect, it } from "vitest";

import { IMAGE_OMITTED_NOTE, keepImagesWithinBudget } from "@/lib/tensor-image-budget";

const image = (letter: string, size: number) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${letter.repeat(size)}` });
const message = (...content: unknown[]) => ({ type: "message", role: "user", content });

describe("images in a model request", () => {
  it("keeps the newest within the budget and turns older ones into a note, in place", () => {
    const body = {
      input: [
        message({ type: "input_text", text: "here are 8" }, image("A", 900), image("B", 900)),
        { type: "function_call", call_id: "c1", name: "view_image", arguments: "{}" },
        { type: "function_call_output", call_id: "c1", output: [image("C", 900)] },
        message(image("D", 900)),
      ],
    };
    expect(keepImagesWithinBudget(body, 2_000)).toBe(2);
    const [first, , tool, last] = body.input as Array<{ content?: unknown[]; output?: unknown[] }>;
    expect(first.content).toEqual([
      { type: "input_text", text: "here are 8" },
      { type: "input_text", text: IMAGE_OMITTED_NOTE },
      { type: "input_text", text: IMAGE_OMITTED_NOTE },
    ]);
    expect(tool.output?.[0]).toMatchObject({ type: "input_image" });
    expect(last.content?.[0]).toMatchObject({ type: "input_image" });
  });

  it("leaves a request within the budget, and links that are not inline, alone", () => {
    const body = { input: [message(image("A", 10), { type: "input_image", image_url: "https://example.com/a.png" })] };
    const before = JSON.stringify(body);
    expect(keepImagesWithinBudget(body, 2_000)).toBe(0);
    expect(JSON.stringify(body)).toBe(before);
    expect(keepImagesWithinBudget({ input: "just text" })).toBe(0);
  });
});
