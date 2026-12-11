/**
 * Five-field cron (minute hour day-of-month month day-of-week) in an IANA
 * time zone, for agent run schedules. Supports `*`, lists `1,15`, ranges
 * `1-5`, steps `*\/10` and `8-18/2`, and day names / month names. Day of
 * week 0 and 7 are Sunday. When both day fields are restricted, a day
 * matching either runs (standard cron).
 */

type Field = { values: Set<number>; any: boolean };
export interface Cron { minute: Field; hour: Field; dom: Field; month: Field; dow: Field }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseField(raw: string, min: number, max: number, names?: string[]): Field {
    const any = raw === '*';
    const values = new Set<number>();
    const toNum = (token: string): number => {
        const lower = token.toLowerCase();
        const named = names ? names.indexOf(lower) : -1;
        const n = named >= 0 ? named + (min === 1 ? 1 : 0) : Number(token);
        if (!Number.isInteger(n)) throw new Error(`"${token}" isn't a number`);
        return n;
    };
    for (const part of raw.split(',')) {
        const [range, stepRaw] = part.split('/');
        const step = stepRaw === undefined ? 1 : Number(stepRaw);
        if (!Number.isInteger(step) || step < 1) throw new Error(`bad step in "${part}"`);
        let lo: number;
        let hi: number;
        if (range === '*') {
            lo = min; hi = max;
        } else if (range.includes('-')) {
            const [a, b] = range.split('-');
            lo = toNum(a); hi = toNum(b);
        } else {
            lo = toNum(range); hi = stepRaw === undefined ? lo : max;
        }
        if (lo < min || hi > max || lo > hi) throw new Error(`"${part}" is outside ${min}-${max}`);
        for (let v = lo; v <= hi; v += step) values.add(v);
    }
    return { values, any };
}

export function parseCron(expression: string): Cron {
    const fields = expression.trim().split(/\s+/);
    if (fields.length !== 5) throw new Error('A schedule has five fields: minute hour day-of-month month day-of-week');
    const dow = parseField(fields[4], 0, 7, DAYS);
    if (dow.values.has(7)) { dow.values.delete(7); dow.values.add(0); }
    return {
        minute: parseField(fields[0], 0, 59),
        hour: parseField(fields[1], 0, 23),
        dom: parseField(fields[2], 1, 31),
        month: parseField(fields[3], 1, 12, MONTHS),
        dow,
    };
}

export function isValidTimeZone(zone: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function localParts(date: Date, zone: string) {
    let f = formatters.get(zone);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' });
        formatters.set(zone, f);
    }
    const parts: Record<string, string> = {};
    for (const p of f.formatToParts(date)) parts[p.type] = p.value;
    return {
        month: Number(parts.month), day: Number(parts.day),
        hour: Number(parts.hour) % 24, minute: Number(parts.minute),
        dow: DAYS.indexOf((parts.weekday ?? '').slice(0, 3).toLowerCase()),
    };
}

function dayMatches(cron: Cron, p: ReturnType<typeof localParts>): boolean {
    if (!cron.month.values.has(p.month)) return false;
    const domOk = cron.dom.values.has(p.day);
    const dowOk = cron.dow.values.has(p.dow);
    if (!cron.dom.any && !cron.dow.any) return domOk || dowOk;
    return domOk && dowOk;
}

/** The first time strictly after `after` the schedule fires, or null if none within ~5 years. */
export function nextCronTime(cron: Cron, zone: string, after: Date): Date | null {
    const MINUTE = 60_000;
    let t = Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE;
    const limit = t + 5 * 366 * 24 * 60 * MINUTE;
    while (t < limit) {
        const p = localParts(new Date(t), zone);
        if (!dayMatches(cron, p)) {
            // Skip to the next local midnight (time zones move by whole/half hours; re-check lands safely).
            t += ((23 - p.hour) * 60 + (60 - p.minute)) * MINUTE;
            continue;
        }
        if (!cron.hour.values.has(p.hour)) {
            t += (60 - p.minute) * MINUTE;
            continue;
        }
        if (!cron.minute.values.has(p.minute)) {
            t += MINUTE;
            continue;
        }
        return new Date(t);
    }
    return null;
}
