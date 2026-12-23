/**
 * PII detection for gateway input.
 *
 * The only built-in protection Cencori offers, and only when a project turns
 * it on. What is found is hidden from the model (lib/safety/pii-redaction.ts);
 * it never stops the request. No scoring or keyword heuristics — those
 * produced false positives and added latency.
 *
 * Every quantifier is bounded: whole conversations are scanned, tool results
 * included, and an open-ended one goes quadratic on a long unbroken string.
 */

export interface SafetyResult {
    safe: boolean;
    reasons: string[];
}

export type PIIType = 'EMAIL' | 'PHONE' | 'SSN' | 'CARD';

export interface PIIMatch {
    type: PIIType;
    reason: string;
    start: number;
    end: number;
    value: string;
}

// "dot" and "at" written out must stand apart or in brackets. Matched inside words, ordinary
// code read as an email: `obj.data.value` is "obj . d at a . value".
const DOT = String.raw`(?:\s{1,3}dot\s{1,3}|\s{0,3}[\[(]dot[\])]\s{0,3}|\.)`;
const AT = String.raw`(?:\s{1,3}at\s{1,3}|\s{0,3}[\[(]at[\])]\s{0,3}|\s{0,3}@\s{0,3})`;

const EMAIL = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}\b/g;
// Obfuscated email: "john dot smith at company dot org" or "john.smith [at] company [dot] org"
const EMAIL_OBFUSCATED = new RegExp(
    String.raw`\b[A-Za-z0-9]{1,64}${DOT}[A-Za-z0-9]{1,64}${AT}[A-Za-z0-9-]{1,63}(?:${DOT}[A-Za-z0-9-]{1,63}){0,3}${DOT}[A-Za-z]{2,24}\b`,
    'gi',
);
const PHONE = /(?:\+\d{1,2}\s?)?(?:\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g;
const SSN = /\b\d{3}-\d{2}-\d{4}\b/g;
const CARD = /\b\d(?:[ -]{0,2}\d){12,18}\b/g;
const CARD_CONTEXT = /\b(?:credit|debit|payment|card(?:\s+number)?)\b/i;

/**
 * Luhn algorithm check for credit card validity
 */
function isLuhnValid(cardNumber: string): boolean {
    const digits = cardNumber.replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) return false;

    let sum = 0;
    let shouldDouble = false;
    for (let i = digits.length - 1; i >= 0; i--) {
        let digit = parseInt(digits[i]);
        if (shouldDouble) {
            digit *= 2;
            if (digit > 9) digit -= 9;
        }
        sum += digit;
        shouldDouble = !shouldDouble;
    }
    return sum % 10 === 0;
}

/**
 * A bare number that is a JSON value (`"id": 1734912345`) is a timestamp or a record id, and
 * swapping it for text would change its type in whatever tool reads it back.
 */
function isJsonNumber(text: string, start: number, value: string): boolean {
    return /^\d+$/.test(value) && /"\s{0,3}:\s{0,3}$/.test(text.slice(Math.max(0, start - 8), start));
}

/** Every piece of PII in the text, in order, none overlapping another. */
export function findPII(text: string): PIIMatch[] {
    if (!text) return [];
    const found: PIIMatch[] = [];
    const take = (type: PIIType, reason: string, pattern: RegExp, accept?: (value: string, start: number) => boolean) => {
        for (const match of text.matchAll(pattern)) {
            const start = match.index;
            const value = match[0];
            const end = start + value.length;
            if (accept && !accept(value, start)) continue;
            // The earlier, more specific kind keeps the characters it claimed.
            if (found.some((other) => start < other.end && end > other.start)) continue;
            found.push({ type, reason, start, end, value });
        }
    };

    take('EMAIL', 'Email address detected', EMAIL);
    take('EMAIL', 'Obfuscated email address detected', EMAIL_OBFUSCATED);
    let cardContext: boolean | null = null;
    take('CARD', 'Card number detected', CARD, (value, start) =>
        !isJsonNumber(text, start, value)
        && (isLuhnValid(value) || (cardContext ??= CARD_CONTEXT.test(text))));
    take('SSN', 'SSN detected', SSN);
    take('PHONE', 'Phone number detected', PHONE, (value, start) => !isJsonNumber(text, start, value));
    return found.sort((a, b) => a.start - b.start);
}

const REASON_ORDER = [
    'Email address detected',
    'Obfuscated email address detected',
    'Phone number detected',
    'SSN detected',
    'Card number detected',
];

/** Returns one reason per PII type found; safe when none. */
export function detectPII(text: string): SafetyResult {
    const seen = new Set(findPII(text).map((match) => match.reason));
    const reasons = REASON_ORDER.filter((reason) => seen.has(reason));
    return { safe: reasons.length === 0, reasons };
}
