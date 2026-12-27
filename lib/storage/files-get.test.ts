import http from "node:http";
import type { AddressInfo } from "node:net";
import { createDedupeFetch } from "next/dist/server/lib/dedupe-fetch";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/flags", () => ({ isBetterAuthEnabled: () => true }));

/** Storage, as far as reading goes: one file, its words, and one read that fails once. */
let broken = 1;
const server = http.createServer((request, response) => {
  const path = decodeURIComponent(request.url ?? "");
  if (path.endsWith("flaky.txt") && broken-- > 0) return void response.writeHead(503).end("busy");
  if (path.endsWith("missing.xlsx")) return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": path.endsWith(".txt") ? "text/plain" : "application/xlsx" });
  // In two parts, as a file comes over a network.
  response.write(Buffer.alloc(9_000, "a"));
  setTimeout(() => response.end("b"), 20);
});
const own = globalThis.fetch;

beforeAll(async () => {
  await new Promise<void>((ready) => server.listen(0, ready));
  vi.stubEnv("FILES_S3_ENDPOINT", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  for (const name of ["FILES_S3_BUCKET", "FILES_S3_ACCESS_KEY_ID", "FILES_S3_SECRET_ACCESS_KEY"]) vi.stubEnv(name, "test");
  // As Next has it on the server.
  globalThis.fetch = createDedupeFetch(own) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = own;
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
});

describe("reading a stored file under Next's fetch", () => {
  it("lets go of a file it does not read, at once", async () => {
    const { getFile } = await import("@/lib/storage/files");
    const file = await getFile("tensor-files", "a.xlsx");
    const gone = await Promise.race([file!.body!.cancel().then(() => "gone"), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 1_000))]);
    expect(gone).toBe("gone");
  });

  it("reads the files sent with a message", async () => {
    const { readChatFiles } = await import("@/lib/tensor-chat-files");
    const files = await readChatFiles("c1", [{ key: "chats/c1/x/Sales.xlsx", name: "Sales.xlsx" }]);
    expect(files.map((file) => [file.name, file.text?.length])).toEqual([["Sales.xlsx", 9_001]]);
  });

  it("tries once more when storage is busy, and says when there is no such file", async () => {
    const { getFile } = await import("@/lib/storage/files");
    expect(await (await getFile("tensor-files", "flaky.txt"))!.text()).toHaveLength(9_001);
    expect(await getFile("tensor-files", "missing.xlsx")).toBeNull();
  });
});

