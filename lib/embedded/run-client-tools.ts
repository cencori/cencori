/**
 * The caller's own tools on a run: function definitions sent with a run
 * request or stored on a schedule. Cencori never runs them. When the model
 * calls one, the run waits (requires_action), the caller gets action.required
 * with the arguments, runs the tool on its side and posts the result to
 * POST /v1/actions/:id/approve { output }, and the run carries on.
 */
export const CLIENT_TOOLS_MAX = 32;
const CLIENT_TOOLS_MAX_BYTES = 65_536;
const NAME = /^[a-zA-Z0-9_-]{1,64}$/;

export type ClientTool = {
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
};

/** Check `tools` as a request sends them: [{ type: "function", function: { name, description?, parameters? } }] or [{ name, description?, parameters? }]. */
export function checkClientTools(value: unknown): { ok: true; tools: ClientTool[] } | { ok: false; message: string } {
    if (value === undefined || value === null) return { ok: true, tools: [] };
    if (!Array.isArray(value)) return { ok: false, message: 'tools must be an array of function tools' };
    if (value.length > CLIENT_TOOLS_MAX) return { ok: false, message: `tools can hold up to ${CLIENT_TOOLS_MAX} tools` };
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > CLIENT_TOOLS_MAX_BYTES) return { ok: false, message: 'tools exceed the 64 KiB limit' };
    const tools: ClientTool[] = [];
    const seen = new Set<string>();
    for (const [i, raw] of value.entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: `tools[${i}] must be an object` };
        const entry = raw as Record<string, unknown>;
        if (entry.type !== undefined && entry.type !== 'function') return { ok: false, message: `tools[${i}].type must be "function"` };
        const fn = (entry.function && typeof entry.function === 'object' && !Array.isArray(entry.function) ? entry.function : entry) as Record<string, unknown>;
        const name = fn.name;
        if (typeof name !== 'string' || !NAME.test(name)) return { ok: false, message: `tools[${i}] needs a name of letters, digits, _ or - (up to 64)` };
        if (seen.has(name)) return { ok: false, message: `tools has "${name}" twice` };
        seen.add(name);
        if (fn.description !== undefined && typeof fn.description !== 'string') return { ok: false, message: `tools[${i}].description must be a string` };
        const parameters = fn.parameters ?? { type: 'object', properties: {} };
        if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) return { ok: false, message: `tools[${i}].parameters must be a JSON schema object` };
        tools.push({
            type: 'function',
            function: { name, description: ((fn.description as string | undefined) ?? '').slice(0, 2000), parameters: parameters as Record<string, unknown> },
        });
    }
    return { ok: true, tools };
}

/** Stored tools read back (a run's input_ref or a schedule row); anything malformed is dropped. */
export function readClientTools(value: unknown): ClientTool[] {
    const checked = checkClientTools(value);
    return checked.ok ? checked.tools : [];
}
