/**
 * The channel icons Tensor has a picture of its own for. A channel keeps the emoji; the website, the
 * desktop and the phone each show the picture it stands for, and hold the same list: change all four.
 */
export const CHANNEL_ICONS = [
  "💬", "🔬", "📚", "💼", "💡", "🎯", "🏠", "✈️",
  "💰", "📈", "🧾", "🛒", "🍳", "💪", "❤️", "🎓",
  "✍️", "🎨", "🎵", "🎬", "📰", "⚽️", "🙏", "🎉",
] as const;

const plain = (icon: string) => icon.replace(/\uFE0F/g, "");

/** One of the set, as the set writes it, or null: a model may leave out the variation selector. */
export function pictureIcon(given: unknown): string | null {
  return typeof given === "string" ? (CHANNEL_ICONS.find((one) => plain(one) === plain(given.trim())) ?? null) : null;
}
