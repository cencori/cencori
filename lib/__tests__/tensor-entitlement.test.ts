import { describe, expect, it } from "vitest";
import {
  readProxiedTensorTurn,
  TENSOR_MODEL_POLICY_HEADER,
  TENSOR_TURN_HEADER,
  TENSOR_USER_HEADER,
} from "@/lib/tensor-entitlement";

const PRODUCT_KEY = "csk_product_key_for_tensor";
const USER = "01965881-fb23-4bd1-a778-d48530b7c853";

function headers(values: Record<string, string>) {
  return new Headers(values);
}

describe("a Tensor call that arrives through the proxy", () => {
  it("is attributed to the user the proxy named", () => {
    expect(
      readProxiedTensorTurn(
        headers({ [TENSOR_USER_HEADER]: USER, [TENSOR_MODEL_POLICY_HEADER]: "open_weight" }),
        PRODUCT_KEY,
        PRODUCT_KEY,
      ),
    ).toEqual({ userId: USER, modelPolicy: "open_weight", turnKey: null });
  });

  it("carries the turn it is part of, when the proxy names one that is well formed", () => {
    const read = (turn: string) =>
      readProxiedTensorTurn(headers({ [TENSOR_USER_HEADER]: USER, [TENSOR_MODEL_POLICY_HEADER]: "frontier", [TENSOR_TURN_HEADER]: turn }), PRODUCT_KEY, PRODUCT_KEY)?.turnKey;
    expect(read("6f1c2c7e-1b2a-4c3d-9e8f-0a1b2c3d4e5f")).toBe("6f1c2c7e-1b2a-4c3d-9e8f-0a1b2c3d4e5f");
    expect(read("plain:abc_1")).toBe("plain:abc_1");
    expect(read("not a key; drop table")).toBeNull();
  });

  /** The reason the headers are safe to believe: only the server holds the product key. */
  it("is not believed on any other key", () => {
    expect(
      readProxiedTensorTurn(
        headers({ [TENSOR_USER_HEADER]: USER, [TENSOR_MODEL_POLICY_HEADER]: "frontier" }),
        "csk_a_customers_own_key",
        PRODUCT_KEY,
      ),
    ).toBeNull();
  });

  it("is not believed when no product key is configured", () => {
    expect(
      readProxiedTensorTurn(
        headers({ [TENSOR_USER_HEADER]: USER, [TENSOR_MODEL_POLICY_HEADER]: "auto" }),
        "",
        "",
      ),
    ).toBeNull();
  });

  it("needs a real user and a known model policy", () => {
    expect(
      readProxiedTensorTurn(
        headers({ [TENSOR_USER_HEADER]: "everyone", [TENSOR_MODEL_POLICY_HEADER]: "auto" }),
        PRODUCT_KEY,
        PRODUCT_KEY,
      ),
    ).toBeNull();
    expect(
      readProxiedTensorTurn(
        headers({ [TENSOR_USER_HEADER]: USER, [TENSOR_MODEL_POLICY_HEADER]: "unlimited" }),
        PRODUCT_KEY,
        PRODUCT_KEY,
      ),
    ).toBeNull();
    expect(readProxiedTensorTurn(headers({}), PRODUCT_KEY, PRODUCT_KEY)).toBeNull();
  });
});
