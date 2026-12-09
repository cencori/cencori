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
    if (!set.size) running.delete(chatId);
  };
}

/** Stops every answer being written in a conversation; how many there were. */
export function stopTurns(chatId: string): number {
  const set = running.get(chatId);
  if (!set) return 0;
  for (const controller of set) controller.abort();
  running.delete(chatId);
  return set.size;
}
