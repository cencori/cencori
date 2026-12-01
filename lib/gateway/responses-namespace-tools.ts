/**
 * Responses "namespace" tools on providers that only know function tools.
 *
 * A namespace (`{ type: 'namespace', name, description, tools: [...] }`) groups tools under one
 * name; Tensor's agent runtime offers every MCP server's tools this way (`mcp__tensor_scholar`
 * holding `search_papers`, `verify_citations`, ...). Chat-completions providers have no such
 * thing, and the gateway used to drop the whole namespace as an unknown built-in tool, so the
 * model never saw a single MCP tool: no research tools, no memory, no photo search.
 *
 * Here each tool in a namespace becomes a top-level tool named `<namespace>__<name>`. When the
 * model calls one, the call goes back to the client as the namespaced call it expects (`name`
 * plus `namespace`), so the client cannot tell the namespace was flattened. History that carries
 * a `namespace` is joined back into the flat name by responses-translate.ts.
 */

/** The runtime's own namespace for plain functions: its tools are sent, and called, unprefixed. */
const DEFAULT_NAMESPACE = 'functions';

export type NamespacedName = { namespace: string; name: string };

type NamespaceTool = {
    type: 'namespace';
    name: string;
    description?: string;
    tools: Array<Record<string, unknown>>;
};

function isNamespaceTool(tool: unknown): tool is NamespaceTool {
    return (
        !!tool &&
        typeof tool === 'object' &&
        (tool as { type?: unknown }).type === 'namespace' &&
        typeof (tool as { name?: unknown }).name === 'string' &&
        Array.isArray((tool as { tools?: unknown }).tools)
    );
}

/** The one name a namespaced tool goes by on the chat wire. */
export function flatToolName(namespace: string | null | undefined, name: string): string {
    if (!namespace || namespace === DEFAULT_NAMESPACE) return name;
    return namespace.endsWith('_') ? `${namespace}${name}` : `${namespace}__${name}`;
}

/**
 * Swap every namespace for its tools, renamed flat, and remember what each flat name stands for.
 * Function and custom tools inside keep their shape (custom ones are translated after this).
 */
export function translateNamespaceTools<T>(tools: T[] | undefined): {
    tools: Array<T | Record<string, unknown>> | undefined;
    namespacedNames: Map<string, NamespacedName>;
} {
    const namespacedNames = new Map<string, NamespacedName>();
    if (!tools) return { tools, namespacedNames };
    const translated: Array<T | Record<string, unknown>> = [];
    for (const tool of tools) {
        if (!isNamespaceTool(tool)) {
            translated.push(tool);
            continue;
        }
        const plain = tool.name === DEFAULT_NAMESPACE;
        for (const inner of tool.tools) {
            if (!inner || typeof inner !== 'object' || typeof inner.name !== 'string' || !inner.name) continue;
            const flat = flatToolName(tool.name, inner.name);
            if (!plain) namespacedNames.set(flat, { namespace: tool.name, name: inner.name });
            translated.push({ ...inner, name: flat });
        }
    }
    return { tools: translated, namespacedNames };
}

/** A call the model made by flat name, put back as the client named it. */
export function namespacedCall(
    flat: string,
    namespacedNames: ReadonlyMap<string, NamespacedName> | undefined,
): { name: string; namespace?: string } {
    const found = namespacedNames?.get(flat);
    return found ? { name: found.name, namespace: found.namespace } : { name: flat };
}
