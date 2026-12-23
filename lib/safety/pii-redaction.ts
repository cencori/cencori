import { createHmac } from 'node:crypto';
import { findPII, type PIIType } from '@/lib/safety/content-filter';
import type { UnifiedMessage } from '@/lib/providers/base';

/**
 * Hides PII from the model without stopping the request.
 *
 * Each value is swapped for a placeholder such as `[EMAIL_kqzvta]` before the model sees it, and
 * swapped back in the answer and in tool calls, so the model can still say "I'll write to
 * [EMAIL_kqzvta]" and the mail goes to the right person.
 *
 * The placeholder is made from the value, not from a counter: `[EMAIL_1]` in a saved memory or an
 * earlier turn would be filled in with whichever address came first in a later request.
 */

const SECRET = () => process.env.PII_PLACEHOLDER_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || 'cencori-pii';

/** Letters only, so a placeholder can never read as a number itself. */
function placeholderFor(type: PIIType, value: string, scope: string): string {
    const digest = createHmac('sha256', SECRET()).update(`pii-placeholder\0${scope}\0${type}\0${value}`).digest();
    let id = '';
    for (let i = 0; i < 8; i++) id += String.fromCharCode(97 + (digest[i] % 26));
    return `[${type}_${id}]`;
}

/** The text with its PII hidden. What each placeholder stands for is added to `tokenMap`. */
export function hidePII(text: string, tokenMap: Map<string, string>, scope: string): string {
    const found = findPII(text);
    if (found.length === 0) return text;
    let out = '';
    let at = 0;
    for (const match of found) {
        const placeholder = placeholderFor(match.type, match.value, scope);
        tokenMap.set(placeholder, match.value);
        out += text.slice(at, match.start) + placeholder;
        at = match.end;
    }
    return out + text.slice(at);
}

/**
 * The whole conversation with its PII hidden: what was said, what tools returned, the arguments
 * of earlier calls. Earlier turns count as much as the last one, since answers go back to the
 * caller with the real values in them and return here as history.
 */
export function hidePIIInMessages(
    messages: UnifiedMessage[],
    tokenMap: Map<string, string>,
    scope: string,
): UnifiedMessage[] {
    const hide = (text: string) => hidePII(text, tokenMap, scope);
    return messages.map((message) => ({
        ...message,
        ...(typeof message.content === 'string' ? { content: hide(message.content) } : {}),
        ...(message.reasoningContent ? { reasoningContent: hide(message.reasoningContent) } : {}),
        ...(message.tool_calls
            ? {
                tool_calls: message.tool_calls.map((call) =>
                    typeof call.function?.arguments === 'string'
                        ? { ...call, function: { ...call.function, arguments: hide(call.function.arguments) } }
                        : call),
            }
            : {}),
    }));
}

/**
 * Tool-call arguments with the real values back in. They are JSON, so a value is escaped as one;
 * and models sometimes drop the brackets around a placeholder there, which is accepted too.
 */
export function restoreToolArguments(args: string, tokenMap: Map<string, string> | undefined): string {
    if (!args || !tokenMap || tokenMap.size === 0) return args;
    let out = args;
    for (const [placeholder, value] of tokenMap) {
        const escaped = JSON.stringify(value).slice(1, -1);
        out = out.split(placeholder).join(escaped);
        const bare = /^\[([A-Z]+_[a-z]{8})\]$/.exec(placeholder)?.[1];
        if (bare) out = out.split(bare).join(escaped);
    }
    return out;
}

const PLACEHOLDER_NOTE =
    'Some private details in this conversation (email addresses, phone numbers, card or ID numbers) are hidden from you and '
    + 'shown as placeholders: a kind and some letters in square brackets, [EMAIL_…] or [CARD_…]. Each one stands for the same real value every time. '
    + 'Carry on as normal, and do not remark on it unless they ask. Where a detail belongs in your answer or in a tool call, write its placeholder exactly as shown, '
    + 'brackets included: the real value is put back after you. Never guess at a hidden value.';

/** Tells the model what the placeholders are, after any leading system messages. */
export function withPlaceholderNote(messages: UnifiedMessage[]): UnifiedMessage[] {
    let insertAt = 0;
    while (insertAt < messages.length && messages[insertAt].role === 'system') insertAt++;
    return [...messages.slice(0, insertAt), { role: 'system', content: PLACEHOLDER_NOTE }, ...messages.slice(insertAt)];
}
