/**
 * The answers being written now, by conversation, so Stop can end one (DELETE on its messages).
 * An answer no longer ends when its reader leaves: they may close the app and come back to it, or
 * be told it is done. Kept in this server's memory: a conversation's answer runs where it started.
 */

const running = new Map<string, Set<AbortController>>();

export function trackTurn(chatId: string, controller: AbortController): () => void {
  const set = running.get(chatId) ?? new Set<AbortController>();
  set.add(controller);
  running.set(chatId, set);
  return () => {
    set.delete(controller);
    if (set.size || running.get(chatId) !== set) return;
    running.delete(chatId);
    arrived.delete(chatId);
  };
}

/** Whether an answer is being written in a conversation now: someone coming back to it is shown that it is. */
export function isAnswering(chatId: string): boolean {
  return running.has(chatId);
}

/** Stops every answer being written in a conversation; how many there were. */
export function stopTurns(chatId: string): number {
  const set = running.get(chatId);
  if (!set) return 0;
  for (const controller of set) controller.abort();
  running.delete(chatId);
  arrived.delete(chatId);
  return set.size;
}

/**
 * How many messages came in while an answer was being written, by conversation: the answer looks
 * at this as it writes, so it hears of one at once instead of at its next step.
 */
const arrived = new Map<string, number>();

/** They wrote while it was answering (kept already): the answer being written here is told. */
export function noteArrived(chatId: string): void {
  if (running.has(chatId)) arrived.set(chatId, arrivals(chatId) + 1);
}

export function arrivals(chatId: string): number {
  return arrived.get(chatId) ?? 0;
}
