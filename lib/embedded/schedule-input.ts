/**
 * A schedule's fields as a request sends them, checked. Used by create
 * (everything required that has no default) and update (only what was sent).
 */
import { isValidTimeZone } from '@/lib/embedded/cron';
import { computeNextRun } from '@/lib/embedded/run-schedules';
import { checkClientTools } from '@/lib/embedded/run-client-tools';

export type ScheduleFields = {
    name?: string | null; cron?: string; timezone?: string; input?: unknown; metadata?: Record<string, unknown>;
    enabled?: boolean; max_retries?: number; external_user_id?: string | null;
    /** The caller's own tools (lib/embedded/run-client-tools.ts); null clears them. */
    tools?: import('@/lib/embedded/run-client-tools').ClientTool[] | null;
};

export function checkScheduleFields(body: Record<string, unknown>, creating: boolean): { ok: true; fields: ScheduleFields; next_run_at?: string | null } | { ok: false; message: string; param?: string } {
    const fields: ScheduleFields = {};
    if (body.name !== undefined) {
        if (body.name !== null && typeof body.name !== 'string') return { ok: false, message: 'name must be a string', param: 'name' };
        fields.name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) || null : null;
    }
    if (body.cron !== undefined || creating) {
        if (typeof body.cron !== 'string' || !body.cron.trim()) return { ok: false, message: 'cron is required: five fields, e.g. "0 8 * * 1-5" for 8:00 on weekdays', param: 'cron' };
        fields.cron = body.cron.trim().replace(/\s+/g, ' ');
    }
    if (body.timezone !== undefined) {
        if (typeof body.timezone !== 'string' || !isValidTimeZone(body.timezone)) return { ok: false, message: 'timezone must be an IANA time zone, e.g. "Africa/Lagos"', param: 'timezone' };
        fields.timezone = body.timezone;
    }
    if (body.input !== undefined) {
        if (Buffer.byteLength(JSON.stringify(body.input), 'utf8') > 65_536) return { ok: false, message: 'input exceeds the 64 KiB limit', param: 'input' };
        fields.input = body.input;
    }
    if (body.metadata !== undefined) {
        if (!body.metadata || typeof body.metadata !== 'object' || Array.isArray(body.metadata)) return { ok: false, message: 'metadata must be an object', param: 'metadata' };
        fields.metadata = body.metadata as Record<string, unknown>;
    }
    if (body.enabled !== undefined) {
        if (typeof body.enabled !== 'boolean') return { ok: false, message: 'enabled must be a boolean', param: 'enabled' };
        fields.enabled = body.enabled;
    }
    if (body.max_retries !== undefined) {
        if (!Number.isInteger(body.max_retries) || (body.max_retries as number) < 0 || (body.max_retries as number) > 3) return { ok: false, message: 'max_retries must be 0 to 3', param: 'max_retries' };
        fields.max_retries = body.max_retries as number;
    }
    if (body.external_user_id !== undefined) {
        if (body.external_user_id !== null && (typeof body.external_user_id !== 'string' || !body.external_user_id.trim())) return { ok: false, message: 'external_user_id must be a string', param: 'external_user_id' };
        fields.external_user_id = (body.external_user_id as string | null) ?? null;
    }
    if (body.tools !== undefined) {
        const checked = checkClientTools(body.tools);
        if (!checked.ok) return { ok: false, message: checked.message, param: 'tools' };
        fields.tools = checked.tools.length > 0 ? checked.tools : null;
    }
    return { ok: true, fields };
}

/** next_run_at for a cron and zone, or an error message the caller can return. */
export function scheduleNext(cron: string, timezone: string): { ok: true; next: string } | { ok: false; message: string } {
    try {
        const next = computeNextRun(cron, timezone);
        if (!next) return { ok: false, message: 'That schedule never runs' };
        return { ok: true, next };
    } catch (error) {
        return { ok: false, message: `cron: ${error instanceof Error ? error.message : 'invalid'}` };
    }
}
