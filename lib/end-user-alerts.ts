/**
 * Alerts for rate plans set to "alert only": the customer may go over a limit,
 * and the project's admins hear about it by email and webhook, once per
 * customer, limit and period (end_user_alerts, database/brimble/9400).
 */

import "server-only";

import { createAdminClient } from "@/lib/supabaseAdmin";

const LIMIT_LABELS: Record<string, string> = {
    requests_per_minute_exceeded: "requests per minute",
    daily_token_limit_exceeded: "daily token limit",
    monthly_token_limit_exceeded: "monthly token limit",
    daily_request_limit_exceeded: "daily request limit",
    monthly_request_limit_exceeded: "monthly request limit",
    daily_spend_limit_exceeded: "daily spend limit",
    monthly_spend_limit_exceeded: "monthly spend limit",
};

export function overageLimitLabel(reason: string): string {
    return LIMIT_LABELS[reason] ?? reason.replace(/_/g, " ");
}

const escape = (value: string) =>
    value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] as string);

export async function sendEndUserOverageAlert(alert: {
    projectId: string;
    endUserId: string;
    externalUserId: string;
    reason: string;
    periodStart: string;
}): Promise<boolean> {
    const db = createAdminClient();
    // Claim the alert first: only the request that inserts the row sends it.
    const { data: claimed, error } = await db
        .from("end_user_alerts")
        .upsert(
            { project_id: alert.projectId, end_user_id: alert.endUserId, reason: alert.reason, period_start: alert.periodStart },
            { onConflict: "end_user_id,reason,period_start", ignoreDuplicates: true },
        )
        .select("end_user_id");
    if (error || !claimed || claimed.length === 0) return false;

    const { data: project } = await db.from("projects").select("name, slug, organization_id").eq("id", alert.projectId).maybeSingle();
    const p = project as { name?: string | null; slug?: string | null; organization_id?: string } | null;
    if (!p?.organization_id) return false;
    const limit = overageLimitLabel(alert.reason);
    const payload = {
        project_id: alert.projectId,
        end_user_id: alert.externalUserId,
        limit: alert.reason,
        period_start: alert.periodStart,
    };

    await Promise.allSettled([
        (async () => {
            const { triggerWebhooks } = await import("@/lib/webhooks/trigger");
            const { WEBHOOK_EVENTS } = await import("@/lib/webhooks/deliver");
            await triggerWebhooks(alert.projectId, WEBHOOK_EVENTS.END_USER_LIMIT_EXCEEDED, payload);
        })(),
        (async () => {
            const { organizationAdminEmails } = await import("@/lib/billing/org-admin-emails");
            const emails = await organizationAdminEmails(db, p.organization_id!);
            if (emails.length === 0) return;
            const projectName = p.name ?? "Your project";
            const { sendEmail } = await import("@/lib/email/sendbyte");
            await sendEmail({
                from: "Cencori <system@send.cencori.com>",
                to: emails,
                subject: `${alert.externalUserId} went over their ${limit} in ${projectName}`,
                html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;margin:0;padding:0;color:#111;">
<div style="max-width:560px;margin:0 auto;padding:32px 24px;">
  <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#555;">Your customer <strong>${escape(alert.externalUserId)}</strong> went over the ${escape(limit)} of their plan in ${escape(projectName)}.</p>
  <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#555;">Their plan is set to alert only, so their requests keep working and are billed as usual. To stop them at the limit instead, set the plan to block.</p>
  <div style="text-align:center;margin:32px 0;">
    <a href="https://cencori.com/dashboard" style="display:inline-block;font-size:14px;font-weight:500;line-height:16px;color:#ffffff;background:#171413;padding:8px 12px;border-radius:8px;text-decoration:none;">Open Revenue</a>
  </div>
  <p style="margin:0;font-size:13px;line-height:1.6;color:#999;">You'll hear once per customer, limit and period.</p>
</div>
</body></html>`,
            });
        })(),
    ]);
    return true;
}
