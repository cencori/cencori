import { describe, expect, it } from "vitest";

import { cleanTensorAvatar, profileJson } from "@/lib/tensor-profile";

describe("Tensor's face on the profile", () => {
  it("keeps a face from the avatar maker", () => {
    expect(cleanTensorAvatar({ person: "Woman", tone: "Medium-Dark", background: "#b07fe8" })).toEqual({
      person: "Woman",
      tone: "Medium-Dark",
      background: "#b07fe8",
    });
  });

  it("refuses anything else", () => {
    expect(cleanTensorAvatar(null)).toBeNull();
    expect(cleanTensorAvatar({ person: "<script>", tone: "Default", background: "#ffffff" })).toBeNull();
    expect(cleanTensorAvatar({ person: "Robot", tone: "Default", background: "red" })).toBeNull();
  });

  it("reads the saved face back, and none when it is missing or broken", () => {
    const user = { email: "a@b.c", user_metadata: {} };
    expect(profileJson({ tensor_avatar: '{"person":"Robot","tone":"Default","background":"#c4b5f2"}' }, user).tensorAvatar).toEqual({
      person: "Robot",
      tone: "Default",
      background: "#c4b5f2",
    });
    expect(profileJson({ tensor_avatar: "not json" }, user).tensorAvatar).toBeNull();
    expect(profileJson(null, user).tensorAvatar).toBeNull();
  });
});
