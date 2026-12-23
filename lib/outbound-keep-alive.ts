/**
 * Keep connections to outside HTTPS hosts (model providers above all) open for
 * a minute between calls. Node's fetch drops an idle connection after about
 * 4 seconds, and the next call then pays for a new TCP and TLS handshake to
 * another continent before the provider sees it.
 *
 * Plain-HTTP calls keep Node's default: those go to our own database and Redis
 * proxies, which close idle connections on their own schedule.
 *
 * Node doesn't export its built-in undici, so the Agent class is taken from the
 * dispatcher fetch already uses. If a Node release changes that, this does
 * nothing and fetch behaves as before.
 */

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');
const KEEP_ALIVE_MS = 60_000;

interface Dispatcher {
    dispatch(options: { origin?: string | URL }, handler: unknown): boolean;
}
type AgentConstructor = new (options: { keepAliveTimeout: number }) => Dispatcher;

let installed = false;

/** Returns whether the longer keep-alive is in place. */
export function keepProviderConnectionsOpen(): boolean {
    if (installed) return true;
    // Touching a fetch class makes Node load undici and set its dispatcher.
    void globalThis.Response;
    const holder = globalThis as unknown as Record<symbol, Dispatcher | undefined>;
    const original = holder[GLOBAL_DISPATCHER];
    if (original?.constructor?.name !== 'Agent') return false;
    try {
        const patient = new (original.constructor as AgentConstructor)({ keepAliveTimeout: KEEP_ALIVE_MS });
        const dispatch = patient.dispatch.bind(patient);
        patient.dispatch = (options, handler) =>
            String(options.origin).startsWith('https:') ? dispatch(options, handler) : original.dispatch(options, handler);
        holder[GLOBAL_DISPATCHER] = patient;
        installed = true;
        return true;
    } catch (error) {
        console.warn('[KeepAlive] Could not extend outbound keep-alive:', error);
        return false;
    }
}
