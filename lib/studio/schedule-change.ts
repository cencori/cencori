import {
    cleanService,
    describeHours,
    describeMinutes,
    readSettings,
    type ScheduleSettings,
} from "@/lib/studio/schedule-slots";

/**
 * A change to the appointment book as the owner says it ("add a 45-minute trim at 5,000", "closed
 * on Sundays", "two chairs"), applied to what is there: services added, replaced or taken off;
 * hours by day name; chairs, the deposit rule, how long a slot waits for its deposit, reminders.
 * Only what is sent changes. Used by Copilot's update_schedule proposal and by Tensor's business
 * tool, so both change the book the same way. Pure: the caller reads and saves.
 */

export type ScheduleChangeArgs = {
    services?: unknown;
    add_services?: unknown;
    remove_services?: unknown;
    hours?: unknown;
    chairs?: unknown;
    deposit?: unknown;
    hold_minutes?: unknown;
    reminders?: unknown;
};

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export function formatMoney(amount: number, currency: string): string {
    try {
        return new Intl.NumberFormat("en-NG", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount);
    } catch {
        return `${currency} ${amount.toLocaleString("en-NG")}`;
    }
}

export function applyScheduleChanges(
    current: ScheduleSettings,
    args: ScheduleChangeArgs,
    currency = "NGN",
): { ok: true; settings: ScheduleSettings; changes: Array<{ label: string; value: string }> } | { ok: false; error: string } {
    const next = { ...current, services: [...current.services], hours: [...current.hours] };
    const changes: Array<{ label: string; value: string }> = [];
    if (Array.isArray(args.services)) {
        const cleaned = args.services.map((item) => (item && typeof item === "object" ? cleanService(item as Record<string, unknown>) : null));
        const bad = cleaned.find((result) => !result?.ok);
        if (bad && !bad.ok) return { ok: false, error: bad.message };
        const services = cleaned.flatMap((result) => (result?.ok ? [result.service] : []));
        if (args.add_services === true) {
            for (const service of services) {
                const index = next.services.findIndex((item) => item.name.toLowerCase() === service.name.toLowerCase());
                if (index >= 0) next.services[index] = { ...service, id: next.services[index].id };
                else next.services.push(service);
            }
        } else next.services = services;
        changes.push({
            label: args.add_services === true ? "Services added" : "Services",
            value: services.map((service) => `${service.name} (${describeMinutes(service.minutes)}${service.price !== null ? `, ${formatMoney(service.price, currency)}` : ""})`).join("; "),
        });
    }
    if (Array.isArray(args.remove_services) && args.remove_services.length) {
        const names = args.remove_services.map((item) => String(item).toLowerCase());
        next.services = next.services.filter((service) => !names.includes(service.name.toLowerCase()));
        changes.push({ label: "Services removed", value: args.remove_services.join(", ") });
    }
    if (args.hours && typeof args.hours === "object") {
        for (const [key, value] of Object.entries(args.hours as Record<string, unknown>)) {
            const index = DAYS.indexOf(key.toLowerCase());
            if (index < 0) continue;
            const day = value as { open?: unknown; close?: unknown } | null;
            next.hours[index] = day && typeof day.open === "string" && typeof day.close === "string" ? { open: day.open, close: day.close } : null;
        }
        changes.push({ label: "Hours", value: describeHours(readSettings(next).hours) });
    }
    if (typeof args.chairs === "number") {
        next.chairs = args.chairs;
        changes.push({ label: "At once", value: `${Math.round(args.chairs)}` });
    }
    if (args.deposit && typeof args.deposit === "object") {
        next.deposit = args.deposit as typeof next.deposit;
        const rule = readSettings(next).deposit;
        changes.push({ label: "Deposit", value: rule.kind === "fixed" ? formatMoney(rule.amount, currency) : rule.kind === "percent" ? `${rule.percent}% of the price` : "None" });
    }
    if (typeof args.hold_minutes === "number") {
        next.hold_minutes = args.hold_minutes;
        changes.push({ label: "Hold for deposit", value: describeMinutes(Math.round(args.hold_minutes)) });
    }
    if (typeof args.reminders === "boolean") {
        next.reminders = args.reminders;
        changes.push({ label: "Reminders", value: args.reminders ? "On" : "Off" });
    }
    if (!changes.length) return { ok: false, error: "Nothing to change. Say what to set." };
    const settings = readSettings(next);
    if (!settings.services.length) return { ok: false, error: "The book needs at least one service (name and how long it takes)." };
    return { ok: true, settings, changes };
}
