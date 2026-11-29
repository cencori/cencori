/**
 * Keeps the images in a model request within a budget, newest first (the inference proxy,
 * app/api/tensor/inference). A chat sends its whole history every turn, photos included, so a chat
 * of photo batches grows by megabytes a message until the request is more than a provider takes.
 * Older images have already informed what the model said after them; the newest, and an image a
 * tool has just returned, matter for the next step. Older ones become a short note, so the history
 * keeps its shape.
 *
 * The runtime keeps the same budget as it builds each request (tensor-rs image_preparation.rs);
 * this holds for any runtime that has not got that yet, and for any client of the proxy.
 */

/** Total base64 image data kept in one request: the runtime's own figure. */
export const IMAGE_BUDGET_BYTES = 2 * 1024 * 1024;

export const IMAGE_OMITTED_NOTE =
  "An earlier image was left out of this request to keep the chat within the model's limit. It is still in the project's files.";

type Part = { type?: unknown; image_url?: unknown };

function isInlineImage(part: unknown): part is Part & { image_url: string } {
  if (!part || typeof part !== "object") return false;
  const { type, image_url: url } = part as Part;
  return type === "input_image" && typeof url === "string" && url.startsWith("data:");
}

/** The lists of parts an input item carries: a message's content, a tool output's parts. */
function partLists(item: unknown): unknown[][] {
  if (!item || typeof item !== "object") return [];
  const lists: unknown[][] = [];
  const { content, output } = item as { content?: unknown; output?: unknown };
  if (Array.isArray(content)) lists.push(content);
  if (Array.isArray(output)) lists.push(output);
  return lists;
}

/**
 * Replaces the oldest inline images in a Responses request body's `input` once their total passes
 * the budget. Returns how many were left out (zero when it was within it, or has no list input).
 */
export function keepImagesWithinBudget(body: Record<string, unknown>, budget = IMAGE_BUDGET_BYTES): number {
  const input = body.input;
  if (!Array.isArray(input)) return 0;
  let remaining = budget;
  let omitted = 0;
  for (let i = input.length - 1; i >= 0; i -= 1) {
    for (const parts of partLists(input[i])) {
      for (let j = parts.length - 1; j >= 0; j -= 1) {
        const part = parts[j];
        if (!isInlineImage(part)) continue;
        if (part.image_url.length <= remaining) {
          remaining -= part.image_url.length;
          continue;
        }
        parts[j] = { type: "input_text", text: IMAGE_OMITTED_NOTE };
        omitted += 1;
      }
    }
  }
  return omitted;
}
