import type { TracePart } from "@/lib/tensor-chats";

/*
 * Someone says yes to what Tensor asked before doing (an action that asks first, lib/tensor-actions.ts).
 * Left to the model, it sometimes answered "Sent" without doing it. So a plain yes is carried out by
 * the conversation's route itself, and the model only says how it went.
 */

const YES = /^(yes|yeah|yep|yup|yh|yea|ya|sure|ok|okay|alright|go|go ahead|go for it|do it|do that|please do|send|send it|send them|confirm|confirmed|approved?|proceed|absolutely|definitely|of course|perfect|great|correct)$/;
const FILLER = /\b(please|pls|plz|thanks|thank you|now|then|tensor|abeg|sir|ma|just)\b/g;

/** Only a yes: anything that adds to it, changes it or holds back is for the model to read. */
export function isPlainYes(text: string): boolean {
  if (text.length > 60 || text.includes("?")) return false;
  if (/^\s*(👍|✅|👌)[\u{1F3FB}-\u{1F3FF}]?\s*$/u.test(text)) return true;
  const said = text.toLowerCase().split(/[.,!;\n]+/).map((part) => part.replace(FILLER, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  // "yes send it", "yes go ahead": a yes, and then another.
  return said.length > 0 && said.every((part) => YES.test(part) || YES.test(part.replace(/^(yes|yeah|yep|ok|okay|sure) /, "")));
}

/** What their yes is for: the one thing the message just before asked them about, in Tensor or in an app. */
export function approvedConfirm(text: string, before: { role: string; id: string } | undefined, traces: Map<string, TracePart[]>): { tool: "tensor_do" | "use_app"; confirm: string } | null {
  if (before?.role !== "assistant" || !isPlainYes(text)) return null;
  const waiting = (traces.get(before.id) ?? []).flatMap((part) =>
    part.type === "action" && (part.name === "tensor_do" || part.name === "use_app") && part.status === "done" && part.input.confirm ? [{ tool: part.name, confirm: part.input.confirm } as const] : [],
  );
  return waiting.length === 1 ? waiting[0] : null;
}
