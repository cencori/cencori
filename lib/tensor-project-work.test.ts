import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { capabilitiesNote } from "@/lib/tensor-capabilities";
import { chatWorkFor, webPrompt, workPrompt } from "@/lib/tensor-project-work";

describe("who has Tensor's long work in classic chats", () => {
  const before = process.env.TENSOR_CHAT_WORK;
  afterEach(() => {
    if (before === undefined) delete process.env.TENSOR_CHAT_WORK;
    else process.env.TENSOR_CHAT_WORK = before;
  });

  it("everyone when it is on for all", async () => {
    process.env.TENSOR_CHAT_WORK = "all";
    expect(await chatWorkFor("someone")).toBe(true);
    delete process.env.TENSOR_CHAT_WORK;
    expect(await chatWorkFor("someone")).toBe(true);
  });

  it("nobody when it is off", async () => {
    process.env.TENSOR_CHAT_WORK = "off";
    expect(await chatWorkFor("someone")).toBe(false);
  });
});

describe("what work on a project is told", () => {
  it("how to publish, that a push does not, and to look at the live site", () => {
    const prompt = workPrompt("Add the gallery and publish it.", "Shop");
    expect(prompt).toContain("node /data/home/tools/tensor.mjs publish");
    expect(prompt).toContain("a git push does not publish");
    expect(prompt).toContain("fetch the live address");
    expect(prompt.endsWith("Add the gallery and publish it.")).toBe(true);
  });
});

describe("what work on a website is told", () => {
  const prompt = webPrompt("Register them on https://example.org/register. Name: Ada. Send it.");
  it("to press the button itself, and to say it was sent only when the site said so", () => {
    expect(prompt).toContain("the final button included");
    expect(prompt).toContain("Never say it was sent when you did not see that it was");
    expect(prompt.endsWith("Name: Ada. Send it.")).toBe(true);
  });
  it("to make nothing up, and leave passwords, payments and checks to them", () => {
    expect(prompt).toContain("Never make up a fact about them");
    expect(prompt).toContain("A password, a card number, a payment");
    expect(prompt).toContain("Take control");
  });
  it("what Tensor knows it can do follows from having the browser", () => {
    expect(capabilitiesNote(["use_browser"])).toContain("fill in and send forms");
    expect(capabilitiesNote(["web_search"])).not.toContain("fill in and send forms");
  });
});
