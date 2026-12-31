import { describe, expect, it } from "vitest";
import { foundIds } from "@/lib/tensor-chat-apps";
import { addressName, placedIn, usedAddresses, whereNote } from "@/lib/tensor-delivery-address";

describe("where they said they are", () => {
  it("is found in what they say, and nothing else is", () => {
    for (const said of ["I stay in Ota, Idiroko road", "I don't live in Ilupeju anymore", "my house is at Iyana Iyesi", "They live in Ota, Ogun State.", "Lives in Ota.", "I moved to Ota last month", "deliver it to Bells Drive", "I'm not in Lagos", "Bola's home address is 4 Idiroko Road, Ota."]) expect(placedIn(said), said).not.toBe("");
    for (const said of ["I need to get something to eat.", "From chicken republic.", "Make the button blue", "The site is live now"]) expect(placedIn(said), said).toBe("");
    expect(placedIn("Fix the login page. I stay in Ota. Then deploy.")).toBe("I stay in Ota.");
  });
  it("goes to the model with the address by name", () => {
    const note = whereNote([{ on: "2026-12-30", said: "I stay in Ota" }], "Ilupeju Road");
    expect(note).toContain('"Ilupeju Road"');
    expect(note).toContain("(2026-12-30) I stay in Ota");
  });
  it("knows an address by its id, newest reading first", () => {
    // As Chowdeck lists them.
    const read = JSON.stringify(foundIds({ status: "success", data: [{ id: 101, pretty_name: "Ilupeju Road, Lagos", city: "Lagos" }] }));
    expect(addressName([{ type: "action", input: { action: "get_saved_addresses", found: read } }], "101")).toBe("Ilupeju Road, Lagos");
    const step = (label: string) => ({ type: "action", input: { action: "get_saved_addresses", found: JSON.stringify([{ label, ids: { id: "101" } }]) } });
    expect(addressName([step("Old"), step("Ilupeju Road")], "101")).toBe("Ilupeju Road");
    expect(addressName([step("Old")], "7")).toBeNull();
    expect([...usedAddresses([{ type: "action", input: { address: "101" } }, { type: "text" }])]).toEqual(["101"]);
  });
});
