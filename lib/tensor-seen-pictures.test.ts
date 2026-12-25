import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, Uint8Array>();
vi.mock("@/lib/storage/files", () => ({
  putFile: async (_bucket: string, key: string, body: Uint8Array) => {
    store.set(key, body);
    return { error: null };
  },
  getFile: async (_bucket: string, key: string) => (store.has(key) ? new Response(new Uint8Array(store.get(key)!)) : null),
  fileUrl: (bucket: string, key: string) => `https://cencori.com/api/files/${bucket}/${key}`,
}));

import { keepPicture, keepWhatItShows, pictureKeys, readSeenPictures } from "@/lib/tensor-seen-pictures";

const PNG = `data:image/png;base64,${Buffer.from("a picture").toString("base64")}`;

describe("pictures made ready in the composer", () => {
  beforeEach(() => store.clear());

  it("gives a message what each picture shows, in order", async () => {
    const [cat, dog] = [await keepPicture("me", PNG), await keepPicture("me", PNG)];
    await keepWhatItShows(cat.key, "A cat on a chair.");
    await keepWhatItShows(dog.key, "A dog.");
    const read = await readSeenPictures("me", [{ key: dog.key }, { key: cat.key }]);
    expect(read).toEqual([{ ...dog, shows: "A dog." }, { ...cat, shows: "A cat on a chair." }]);
  });

  it("refuses a message naming a picture that was never seen", async () => {
    const kept = await keepPicture("me", PNG);
    expect(await readSeenPictures("me", [{ key: kept.key }])).toBeNull();
  });

  it("never reads another person's picture, or anything else in storage", async () => {
    const theirs = await keepPicture("them", PNG);
    await keepWhatItShows(theirs.key, "Theirs.");
    expect(await readSeenPictures("me", [{ key: theirs.key }])).toBeNull();
    expect(pictureKeys("me", [{ key: "chats/c/x.png" }, { key: `${theirs.key}/../x.png` }, {}, null, "x"])).toEqual([]);
  });

  it("keeps no account id in a picture's public address", async () => {
    expect((await keepPicture("user-1234", PNG)).url).not.toContain("user-1234");
  });
});
