// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readDelivery, wordsOf } from "./tensor-own-whatsapp-store";

const delivery = (field: string, value: object) => ({ entry: [{ changes: [{ field, value: { metadata: { phone_number_id: "n", display_phone_number: "+234 800 000 0000" }, ...value } }] }] });
const read = (field: string, value: object) => readDelivery(delivery(field, value)).get("n")!;
const text = (id: string, from: string | undefined, body: string, more = {}) => ({ id, from, timestamp: "1739230955", type: "text", text: { body }, ...more });

describe("what Meta delivers for someone's own number", () => {
  it("reads the chats from before, both sides", () => {
    const held = read("history", { history: [{ metadata: { phase: 0, chunk_order: 1, progress: 55 }, threads: [
      { id: "16505551234", messages: [text("a", "2348000000000", "Here it is"), text("b", "16505551234", "Thanks!"), { id: "c", from: "16505551234", timestamp: "1739230970", type: "media_placeholder" }] },
      { context: { user_id: "US.1349" }, messages: [text("d", undefined, "Hello", { from_user_id: "US.1349" }), text("e", "2348000000000", "Hi")] },
      { id: "2348000000000", messages: [text("f", "2348000000000", "note to self")] },
    ] }] });
    expect(held.messages.map(({ id, person, mine }) => [id, person, mine])).toEqual([["a", "16505551234", true], ["b", "16505551234", false], ["c", "16505551234", false], ["d", "US.1349", false], ["e", "US.1349", true]]);
    expect(held.messages[0].at).toBe(1_739_230_955_000);
    expect(held.history).toEqual({ progress: 55, declined: false });
    expect(held.fresh).toEqual([]);
  });

  it("knows when they chose not to share them", () => {
    expect(read("history", { history: [{ errors: [{ code: 2593109 }] }] }).history).toEqual({ progress: 0, declined: true });
  });

  it("reads new messages, names, and what is not a message", () => {
    const held = read("messages", { contacts: [{ wa_id: "1", profile: { name: "Ada" } }], messages: [
      text("a", "1", "Are you free?"),
      { id: "b", from: "1", timestamp: "1739230955", type: "reaction", reaction: { emoji: "👍" } },
      { id: "c", from: "1", timestamp: "1739230955", type: "edit", edit: { original_message_id: "a", message: { type: "text", text: { body: "Are you free Friday?" } } } },
      { id: "d", from: "1", timestamp: "1739230955", type: "revoke", revoke: { original_message_id: "z" } },
    ], statuses: [{ id: "s", status: "failed", errors: [{ title: "Too late" }] }, { id: "t", status: "read" }] });
    expect(held.fresh).toEqual([{ id: "a", person: "1", name: "Ada", text: "Are you free?" }]);
    expect(held.messages).toHaveLength(1);
    expect(held.edits).toEqual([{ id: "a", text: "Are you free Friday?" }]);
    expect(held.gone).toEqual(["z"]);
    expect(held.failed).toEqual([{ id: "s", why: "Too late" }]);
    expect(held.names[0]).toEqual({ person: "1", name: "Ada", saved: false });
  });

  it("reads what they wrote on their phone, and their contacts", () => {
    expect(read("smb_message_echoes", { message_echoes: [{ ...text("a", "2348000000000", "On my way"), to: "1" }] }).messages[0]).toMatchObject({ person: "1", mine: true });
    expect(read("smb_app_state_sync", { state_sync: [{ type: "contact", action: "add", contact: { full_name: "Ada Obi", phone_number: "+1 650" } }, { type: "contact", action: "remove", contact: { phone_number: "2" } }] }).names).toEqual([{ person: "1650", name: "Ada Obi", saved: true }]);
  });

  it("says what a message is when it is not words", () => {
    expect(wordsOf({ type: "image", image: { caption: "The receipt" } })).toBe("[photo] The receipt");
    expect(wordsOf({ type: "audio", audio: { id: "1" } })).toBe("[voice note]");
    expect(wordsOf({ type: "unsupported" })).toBe("[something not readable here]");
  });

  it("is untouched by anything else", () => {
    for (const odd of [null, {}, { entry: [{}] }, { entry: [{ changes: [{ field: "messages" }] }] }]) expect(readDelivery(odd).size).toBe(0);
  });
});
