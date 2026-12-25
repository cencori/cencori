import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * The one model setting: what Tensor answers someone with, wherever they talk to it (web, phone,
 * WhatsApp). Maximo is everyone's, on every plan; choosing another starts at Max. What a model costs
 * is what it takes from the allowance, so each says how fast it uses it beside Maximo.
 *
 * What Tensor does by itself (its hello, texting first, schedules, judging email, summaries) stays
 * on Maximo, whatever is chosen. A new model is a new entry here: the web and phone read this list.
 */
export type TensorModel = {
  id: string;
  name: string;
  about: string;
  /** How fast it uses the allowance, beside Maximo's 1 (by price; checked in the tests). */
  times: number;
  /** The most it writes in one go, when that is less than an answer may be. */
  maxTokens?: number;
  /** Reads words only: a turn with a picture in it is answered by Maximo. */
  textOnly?: boolean;
  /** Whether a project's computer knows it (the runtime's model catalog); projects run on Maximo otherwise. */
  projects?: boolean;
};

export const DEFAULT_TENSOR_MODEL = "maximo-atlas-1.5";

export const TENSOR_MODELS: readonly TensorModel[] = [
  { id: DEFAULT_TENSOR_MODEL, name: "Maximo", about: "Recommended. Good at everything, on every plan.", times: 1, projects: true },
  { id: "soltura-4", name: "Soltura 4", about: "Warm conversation, in short answers.", times: 0, maxTokens: 2048, textOnly: true },
  { id: "gpt-6-luna", name: "GPT-6 Luna", about: "Quick and light.", times: 0.5 },
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", about: "Quick and light.", times: 0.5 },
  { id: "glm-5.3-flash", name: "GLM 5.3 Flash", about: "Quick, and good with code.", times: 0.5, projects: true },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", about: "Strong at code and reasoning.", times: 1, projects: true },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", about: "Strong all round.", times: 10 },
  { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", about: "Strong all round.", times: 10 },
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", about: "For hard work and careful writing.", times: 20, projects: true },
  { id: "gpt-6-astra", name: "GPT-6 Astra", about: "For the hardest problems.", times: 50, projects: true },
];

/** The words for how fast a model uses the allowance, as the screens show them. */
export function usageWords(model: TensorModel): string {
  if (model.times === 0) return "Doesn’t use your limit";
  if (model.times === 1) return "Normal usage";
  return model.times < 1 ? "About half the usage of Maximo" : `About ${model.times}x the usage of Maximo`;
}

export function tensorModel(id: unknown): TensorModel | null {
  return typeof id === "string" ? (TENSOR_MODELS.find((one) => one.id === id) ?? null) : null;
}

/** Whether a plan may choose: Max and Ultra, and an arranged plan. */
export function mayChooseModel(policy: string | null | undefined): boolean {
  return policy === "frontier" || policy === "custom";
}

/** The model a turn runs on: what they chose while their plan includes choosing, Maximo otherwise. */
export function modelFor(chosen: unknown, policy: string | null | undefined): TensorModel {
  return (mayChooseModel(policy) ? tensorModel(chosen) : null) ?? TENSOR_MODELS[0];
}

/** The model they chose, whatever their plan is now; null is Maximo. */
export async function readChosenModel(admin: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await admin.from("user_profiles").select("tensor_model").eq("id", userId).maybeSingle();
  return tensorModel((data as { tensor_model: unknown } | null)?.tensor_model)?.id ?? null;
}

async function policyOf(admin: SupabaseClient, userId: string): Promise<string | null> {
  const { getTensorBillingSnapshot } = await import("@/lib/tensor-billing");
  return (await getTensorBillingSnapshot(admin as Parameters<typeof getTensorBillingSnapshot>[0], userId)).plan.modelPolicy;
}

/** The setting as the screens show it. */
export async function modelSetting(admin: SupabaseClient, userId: string) {
  const [chosen, policy] = await Promise.all([readChosenModel(admin, userId), policyOf(admin, userId)]);
  const canChoose = mayChooseModel(policy);
  return {
    model: modelFor(chosen, policy).id,
    canChoose,
    models: TENSOR_MODELS.map((one, at) => ({
      id: one.id,
      name: one.name,
      about: one.about,
      usage: usageWords(one),
      /** The plan it starts at, where theirs does not have it. */
      startsAt: at === 0 || canChoose ? null : "Max",
    })),
  };
}

export type ChoseModel = { ok: true; model: TensorModel } | { ok: false; status: 400 | 403 | 503; error: string };

/** Changes the setting. Anyone may go back to Maximo; another model needs a plan that has it. */
export async function chooseModel(admin: SupabaseClient, userId: string, id: unknown): Promise<ChoseModel> {
  const model = tensorModel(id);
  if (!model) return { ok: false, status: 400, error: "That is not one of the models here." };
  if (model.id !== DEFAULT_TENSOR_MODEL && !mayChooseModel(await policyOf(admin, userId))) {
    return { ok: false, status: 403, error: "Choosing another model starts on the Max plan." };
  }
  const { writeProfile } = await import("@/lib/tensor-profile");
  const written = await writeProfile(admin, userId, { tensor_model: model.id === DEFAULT_TENSOR_MODEL ? null : model.id });
  return written.error ? { ok: false, status: 503, error: "That could not be saved just now." } : { ok: true, model };
}

/** The model project work asked for from a conversation runs on. */
export async function projectModelFor(admin: SupabaseClient, userId: string): Promise<string> {
  const chosen = await readChosenModel(admin, userId);
  if (!chosen) return DEFAULT_TENSOR_MODEL;
  const model = modelFor(chosen, await policyOf(admin, userId));
  return model.projects ? model.id : DEFAULT_TENSOR_MODEL;
}

/** From here on, a model that costs more than Maximo is worth a word about going back. */
const NEARLY_SPENT = 80;

/** What Tensor is told about the setting: what it is, and when to offer going back to Maximo. */
export function modelLine(model: TensorModel, policy: string | null | undefined, percentUsed: number): string {
  const setting = mayChooseModel(policy)
    ? `They choose the model you answer with (Settings, Model), the same on the web, their phone and WhatsApp. It is set to ${model.name}. When they ask to change it, use choose_model.`
    : "The model you answer with is a setting (Settings, Model): theirs is Maximo, and choosing another starts on the Max plan.";
  const offer =
    model.times > 1 && percentUsed >= NEARLY_SPENT
      ? ` They have used ${Math.round(percentUsed)}% of their allowance and ${model.name} uses it about ${model.times} times as fast as Maximo: unless you already have in this conversation, offer once, briefly, after answering, to switch to Maximo so it lasts. Switch only if they say yes.`
      : "";
  return `${setting} Only when they talk about this setting may you say a model's name; you are the same you on any of them.${offer}`;
}

/** Switching when they say so ("use Opus", "go back to the normal one"). */
export const CHOOSE_MODEL_TOOL = {
  type: "function",
  function: {
    name: "choose_model",
    description:
      `Change the model you answer them with, everywhere, only when they ask or say yes to your offer. "Normal", "default" or "auto" is ${DEFAULT_TENSOR_MODEL}. How each uses their allowance: ` +
      TENSOR_MODELS.map((one) => `${one.id} (${one.name}: ${usageWords(one).toLowerCase()})`).join("; ") +
      ". It starts with their next message. If they name a kind (\"Claude\", \"the strongest\") pick the one that fits; if they name one not here, say which there are. Never say it changed unless this succeeded.",
    parameters: {
      type: "object",
      properties: { model: { type: "string", enum: TENSOR_MODELS.map((one) => one.id) } },
      required: ["model"],
    },
  },
} as const;
