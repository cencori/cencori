import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { rpc, describeImage, keepPicture, keepWhatItShows } = vi.hoisted(() => ({ rpc: vi.fn(), describeImage: vi.fn(), keepPicture: vi.fn(), keepWhatItShows: vi.fn() }));
vi.mock("@/lib/tensor-data", () => ({ authenticateTensorDataRequest: async (header: string | null) => (header ? { admin: { rpc }, user: { id: "me" } } : null) }));
vi.mock("@/lib/tensor-auth", () => ({ noStoreHeaders: () => ({}) }));
vi.mock("@/lib/tensor-seen-pictures", () => ({ keepPicture, keepWhatItShows }));
vi.mock("@/lib/tensor-vision", () => ({ describeImage, IMAGE_DATA_URL: /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/, VISION_MODEL: "v" }));

import { POST } from "./route";

const send = (image: unknown) =>
  POST(new NextRequest("https://cencori.com/api/tensor/pictures", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ image }) }));
const PNG = "data:image/png;base64,aGVsbG8=";
const finished = () => rpc.mock.calls.filter(([name]) => name === "basecode_finish_turn").length;

describe("a picture attached in a composer", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    rpc.mockResolvedValue({ data: { allowed: true }, error: null });
    keepPicture.mockResolvedValue({ key: "seen/a/b.png", url: "https://cencori.com/b.png" });
  });

  it("is kept with what it shows", async () => {
    describeImage.mockResolvedValue("A cat on a chair.");
    const answer = await send(PNG);
    expect(await answer.json()).toEqual({ picture: { key: "seen/a/b.png", url: "https://cencori.com/b.png", shows: "A cat on a chair." } });
    expect(keepWhatItShows).toHaveBeenCalledWith("seen/a/b.png", "A cat on a chair.");
    expect(finished()).toBe(1);
  });

  it("is looked at again when the first look fails", async () => {
    describeImage.mockResolvedValueOnce(null).mockResolvedValueOnce("A cat on a chair.");
    expect((await send(PNG)).status).toBe(200);
  });

  it("fails here, not in the message, when it cannot be looked at", async () => {
    describeImage.mockResolvedValue(null);
    expect((await send(PNG)).status).toBe(502);
    expect(describeImage).toHaveBeenCalledTimes(2);
    expect(keepWhatItShows).not.toHaveBeenCalled();
    expect(finished()).toBe(1);
  });

  it("says so when it is a kind that cannot be read, spending nothing", async () => {
    expect((await send("data:image/heic;base64,aGVsbG8=")).status).toBe(415);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("is not looked at past the allowance", async () => {
    rpc.mockResolvedValue({ data: { allowed: false, reason: "pass_budget_limit" }, error: null });
    expect((await send(PNG)).status).toBe(429);
    expect(describeImage).not.toHaveBeenCalled();
  });
});
