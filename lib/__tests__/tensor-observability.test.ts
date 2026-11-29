import { describe, expect, it } from "vitest";
import { tensorObservabilityHeaders } from "@/lib/tensor-observability";

const USER = "11111111-1111-1111-1111-111111111111";

describe("tensorObservabilityHeaders", () => {
  it("traces a cloud task by its id and ignores a client trace", () => {
    expect(tensorObservabilityHeaders({
      userId: USER,
      taskId: "task-1",
      route: "chat/completions",
      incoming: new Headers({ "X-Cencori-Trace-Id": "someone-elses" }),
    })).toEqual({
      "X-Cencori-User-Id": USER,
      "X-Cencori-Tags": "tensor,cloud,chat-completions",
      "X-Cencori-Trace-Id": "tensor-task:task-1",
    });
  });

  it("puts a desktop chat's trace under the signed-in user", () => {
    const headers = tensorObservabilityHeaders({
      userId: USER,
      route: "responses",
      incoming: new Headers({ "X-Cencori-Trace-Id": "chat-9", "X-Cencori-Trace-Name": "Landing page" }),
    });
    expect(headers["X-Cencori-Trace-Id"]).toBe(`tensor:${USER}:chat-9`);
    expect(headers["X-Cencori-Trace-Name"]).toBe("Landing page");
    expect(headers["X-Cencori-Tags"]).toBe("tensor,desktop,responses");
  });

  it("sends no trace when the desktop names none, and never the client's user", () => {
    const headers = tensorObservabilityHeaders({
      userId: USER,
      route: "helpers",
      incoming: new Headers({ "X-Cencori-User-Id": "spoofed" }),
    });
    expect(headers["X-Cencori-Trace-Id"]).toBeUndefined();
    expect(headers["X-Cencori-User-Id"]).toBe(USER);
  });
});
