/**
 * Runs once when the server starts (Next.js instrumentation). In production it starts the sweep
 * that takes up Tensor's background turns and comments left behind by a restart
 * (lib/tensor-background-sweep.ts). Set TENSOR_BACKGROUND_SWEEP=off to keep a server out of it.
 * It also keeps connections to model providers open between calls (lib/outbound-keep-alive.ts).
 */
export async function register() {
  // Written this way so the edge build leaves the import out entirely (Next's own pattern).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { keepProviderConnectionsOpen } = await import("./lib/outbound-keep-alive");
    if (!keepProviderConnectionsOpen()) console.warn("[KeepAlive] Node's fetch agent was not found; provider connections close after a few idle seconds");
    if (process.env.NODE_ENV !== "production" || process.env.TENSOR_BACKGROUND_SWEEP === "off") return;
    // `next build` loads this too; only a running server sweeps.
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { startBackgroundSweep } = await import("./lib/tensor-background-sweep");
    startBackgroundSweep();
  }
}
