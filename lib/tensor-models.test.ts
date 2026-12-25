import { afterEach, describe, expect, it, vi } from "vitest";

const plan = { modelPolicy: "auto" };
vi.mock("@/lib/tensor-billing", () => ({ getTensorBillingSnapshot: vi.fn(async () => ({ plan })) }));

import { SUPPORTED_PROVIDERS } from "@/lib/providers/config";
import { getModelDisplayPrice } from "@/lib/providers/display-pricing";
import { CHOOSE_MODEL_TOOL, chooseModel, DEFAULT_TENSOR_MODEL, modelFor, modelLine, modelSetting, projectModelFor, TENSOR_MODELS, tensorModel, usageWords } from "./tensor-models";

/** user_profiles, holding one person's choice. */
function profile(chosen: string | null) {
  const row: { tensor_model: string | null } = { tensor_model: chosen };
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: row }),
    upsert: async (patch: { tensor_model: string | null }) => {
      row.tensor_model = patch.tensor_model;
      return { error: null };
    },
  };
  return { admin: { from: () => query } as never, row };
}

afterEach(() => {
  plan.modelPolicy = "auto";
});

describe("the model setting", () => {
  it("lists only models Cencori serves with tools, using the allowance as fast as it says", () => {
    const served = SUPPORTED_PROVIDERS.flatMap((provider) => provider.models.map((model) => ({ model })));
    const cost = (id: string) => {
      const found = served.find((one) => one.model.id === id)!;
      return getModelDisplayPrice(id, found.model.type).outputPerMillion!;
    };
    for (const one of TENSOR_MODELS) {
      expect(served.find((entry) => entry.model.id === one.id)?.model.capabilities?.tools, one.id).toBe(true);
      // Billed at $0.435 in, $0.87 out (model_pricing), about Maximo's; the catalog's display price is lower.
      if (one.id === "deepseek-v4-pro") continue;
      expect(cost(one.id) / cost(DEFAULT_TENSOR_MODEL), one.id).toBeCloseTo(one.times, 1);
    }
  });

  it("is Maximo for everyone, and another model only from Max", () => {
    for (const policy of ["auto", "open_weight", null, undefined]) expect(modelFor("claude-opus-5-5", policy).id).toBe(DEFAULT_TENSOR_MODEL);
    for (const policy of ["frontier", "custom"]) expect(modelFor("claude-opus-5-5", policy).id).toBe("claude-opus-5-5");
    expect(modelFor("gpt-4o", "frontier").id).toBe(DEFAULT_TENSOR_MODEL);
    expect(modelFor(null, "frontier").id).toBe(DEFAULT_TENSOR_MODEL);
  });

  it("refuses a model the plan does not have, and always lets them go back to Maximo", async () => {
    const { admin, row } = profile("claude-opus-5-5");
    expect(await chooseModel(admin, "u", "gpt-6-astra")).toMatchObject({ ok: false, status: 403 });
    expect(row.tensor_model).toBe("claude-opus-5-5");
    expect((await modelSetting(admin, "u")).model).toBe(DEFAULT_TENSOR_MODEL);
    expect(await chooseModel(admin, "u", DEFAULT_TENSOR_MODEL)).toMatchObject({ ok: true });
    expect(row.tensor_model).toBeNull();
    expect(await chooseModel(admin, "u", "nonsense")).toMatchObject({ ok: false, status: 400 });
  });

  it("keeps what someone on Max chooses, and says what is locked for others", async () => {
    const { admin, row } = profile(null);
    expect((await modelSetting(admin, "u")).models.map((one) => one.startsAt)).toEqual([null, ...TENSOR_MODELS.slice(1).map(() => "Max")]);
    plan.modelPolicy = "frontier";
    expect(await chooseModel(admin, "u", "claude-sonnet-5-5")).toMatchObject({ ok: true });
    expect(row.tensor_model).toBe("claude-sonnet-5-5");
    const setting = await modelSetting(admin, "u");
    expect(setting).toMatchObject({ canChoose: true, model: "claude-sonnet-5-5" });
    expect(setting.models.every((one) => one.startsAt === null)).toBe(true);
  });

  it("runs a project on the choice only where its computer knows the model", async () => {
    plan.modelPolicy = "frontier";
    expect(await projectModelFor(profile("claude-opus-5-5").admin, "u")).toBe("claude-opus-5-5");
    expect(await projectModelFor(profile("soltura-4").admin, "u")).toBe(DEFAULT_TENSOR_MODEL);
    plan.modelPolicy = "auto";
    expect(await projectModelFor(profile("claude-opus-5-5").admin, "u")).toBe(DEFAULT_TENSOR_MODEL);
  });

  it("offers Maximo only when a costlier model has nearly used the allowance", () => {
    const opus = tensorModel("claude-opus-5-5")!;
    expect(modelLine(opus, "frontier", 85)).toContain("switch to Maximo");
    expect(modelLine(opus, "frontier", 40)).not.toContain("switch to Maximo");
    expect(modelLine(tensorModel("gpt-6-luna")!, "frontier", 95)).not.toContain("switch to Maximo");
    expect(modelLine(TENSOR_MODELS[0], "auto", 95)).toContain("starts on the Max plan");
  });

  it("tells Tensor every model and what it uses", () => {
    for (const one of TENSOR_MODELS) expect(CHOOSE_MODEL_TOOL.function.description).toContain(`${one.id} (${one.name}: ${usageWords(one).toLowerCase()})`);
  });
});
