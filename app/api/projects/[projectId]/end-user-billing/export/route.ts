import { getAuthUser } from "@/lib/auth/get-auth-user";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { createServerClient } from "@/lib/supabaseServer";
import { writeAuditLog } from "@/lib/audit-log";
import { fetchAllRows } from "@/lib/supabase-paginate";

const EXPORT_MAX_ROWS = 50_000;

/** One billed event from the ledger (end_user_usage_events), the numbers invoices are cut from. */
type ExportRow = {
    ref: string;
    end_user_id: string;
    environment: string;
    kind: string;
    meter: string | null;
    model: string | null;
    prompt_tokens: number | string | null;
    completion_tokens: number | string | null;
    total_tokens: number | string | null;
    cost_basis_usd: string | number | null;
    currency: string;
    charge: string | number | null;
    charge_usd: string | number | null;
    invoice_id: string | null;
    occurred_at: string;
};

function parsePeriodToDate(period: string): Date | null {
    const now = Date.now();
    switch (period) {
        case "7d":
            return new Date(now - 7 * 24 * 60 * 60 * 1000);
        case "30d":
            return new Date(now - 30 * 24 * 60 * 60 * 1000);
        case "90d":
            return new Date(now - 90 * 24 * 60 * 60 * 1000);
        case "all":
            return null;
        default:
            return new Date(now - 30 * 24 * 60 * 60 * 1000);
    }
}

function escapeCSV(value: string): string {
    if (value.includes(",") || value.includes('"') || value.includes("\n")) {
        return `"${value.replace(/"/g, '""')}"`;
    }
    return value;
}

async function getProjectWithAccess(projectId: string) {
    const supabase = await createServerClient();
    const {
        data: { user },
        error: userError,
    } = await getAuthUser(supabase);
    if (userError || !user) return { error: "Unauthorized", status: 401 };

    const admin = createAdminClient();
    const { data: project } = await admin
        .from("projects")
        .select("id, organization_id, name")
        .eq("id", projectId)
        .single();

    if (!project) return { error: "Project not found", status: 404 };

    const { data: membership } = await supabase
        .from("organization_members")
        .select("role")
        .eq("organization_id", project.organization_id)
        .eq("user_id", user.id)
        .single();

    if (!membership) return { error: "Insufficient permissions", status: 403 };

    return { project, user, admin };
}

// GET — export end-user usage data as CSV or JSON
export async function GET(
    req: NextRequest,
    { params }: { params: Promise<{ projectId: string }> }
) {
    const { projectId } = await params;
    const result = await getProjectWithAccess(projectId);
    if ("error" in result) {
        return NextResponse.json(
            { error: result.error },
            { status: result.status }
        );
    }

    const { project, user, admin } = result;
    const url = new URL(req.url);
    const format = url.searchParams.get("format") || "csv";
    const period = url.searchParams.get("period") || "30d";
    const endUserId = url.searchParams.get("end_user_id") || null;

    if (!["csv", "json"].includes(format)) {
        return NextResponse.json(
            { error: "Invalid format. Must be csv or json." },
            { status: 400 }
        );
    }

    const startDate = parsePeriodToDate(period);

    try {
        // Paginated: a single select stops at PostgREST's 1,000-row cap no
        // matter what .limit() says, so exports were silently cut to the
        // newest 1,000 requests. Walks pages up to EXPORT_MAX_ROWS; id breaks
        // created_at ties so pages can't skip or repeat a row.
        let rows: ExportRow[];
        try {
            let customerUuid: string | null = null;
            if (endUserId) {
                const { data } = await admin.from("end_users").select("id").eq("project_id", projectId).eq("external_id", endUserId).maybeSingle();
                customerUuid = (data as { id?: string } | null)?.id ?? "00000000-0000-0000-0000-000000000000";
            }
            rows = await fetchAllRows<ExportRow>((from, to) => {
                let query = admin
                    .from("end_user_usage_events")
                    .select("ref, end_user_id, environment, kind, meter, model, prompt_tokens, completion_tokens, total_tokens, cost_basis_usd, currency, charge, charge_usd, invoice_id, occurred_at")
                    .eq("project_id", projectId);
                if (startDate) query = query.gte("occurred_at", startDate.toISOString());
                if (customerUuid) query = query.eq("end_user_id", customerUuid);
                return query
                    .order("occurred_at", { ascending: false })
                    .order("id", { ascending: false })
                    .range(from, to);
            }, { maxRows: EXPORT_MAX_ROWS });
            const ids = [...new Set(rows.map((r) => r.end_user_id))];
            const externalOf = new Map<string, string>();
            for (let i = 0; i < ids.length; i += 500) {
                const { data } = await admin.from("end_users").select("id, external_id").in("id", ids.slice(i, i + 500));
                for (const row of (data ?? []) as Array<{ id: string; external_id: string }>) externalOf.set(row.id, row.external_id);
            }
            rows = rows.map((r) => ({ ...r, end_user_id: externalOf.get(r.end_user_id) ?? r.end_user_id }));
        } catch (error) {
            console.error("[EndUserBilling] Export query error:", error);
            return NextResponse.json(
                { error: "Failed to fetch usage data" },
                { status: 500 }
            );
        }

        const entries = rows;
        const isTruncated = entries.length === EXPORT_MAX_ROWS;
        const dateStr = new Date().toISOString().split("T")[0];

        // Fire audit log for export
        writeAuditLog({
            organizationId: project.organization_id,
            projectId,
            category: "export",
            action: "exported",
            resourceType: "end_user_billing_usage",
            resourceId: projectId,
            actorId: user.id,
            actorEmail: user.email ?? null,
            actorIp:
                req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
                null,
            actorType: "user",
            description: `Exported end-user billing usage (${format}, ${period}, ${entries.length} rows)`,
            metadata: { format, period, end_user_id: endUserId, row_count: entries.length },
        });

        if (format === "csv") {
            const csvHeaders = [
                "Event",
                "Customer",
                "Environment",
                "Kind",
                "Meter",
                "Model",
                "Prompt Tokens",
                "Completion Tokens",
                "Total Tokens",
                "Your Cost (USD)",
                "Currency",
                "Charge",
                "Charge (USD)",
                "Invoice",
                "Time",
            ];

            const csvRows: string[] = [csvHeaders.join(",")];

            for (const row of entries) {
                csvRows.push(
                    [
                        escapeCSV(row.ref),
                        escapeCSV(row.end_user_id),
                        escapeCSV(row.environment),
                        escapeCSV(row.kind),
                        escapeCSV(row.meter || ""),
                        escapeCSV(row.model || ""),
                        String(Number(row.prompt_tokens) || 0),
                        String(Number(row.completion_tokens) || 0),
                        String(Number(row.total_tokens) || 0),
                        String(Number(row.cost_basis_usd) || 0),
                        escapeCSV(row.currency),
                        String(Number(row.charge) || 0),
                        String(Number(row.charge_usd) || 0),
                        escapeCSV(row.invoice_id || ""),
                        escapeCSV(new Date(row.occurred_at).toISOString()),
                    ].join(",")
                );
            }

            const filename = `end-user-usage-${projectId.slice(0, 8)}-${period}-${dateStr}.csv`;

            return new NextResponse(csvRows.join("\n"), {
                headers: {
                    "Content-Type": "text/csv; charset=utf-8",
                    "Content-Disposition": `attachment; filename="${filename}"`,
                    ...(isTruncated ? { "X-Data-Truncated": "true", "X-Max-Rows": "50000" } : {}),
                },
            });
        }

        // JSON export
        const jsonPayload = {
            project_id: projectId,
            period,
            exported_at: new Date().toISOString(),
            total_rows: entries.length,
            truncated: isTruncated,
            usage: entries.map((row) => ({
                event: row.ref,
                end_user_id: row.end_user_id,
                environment: row.environment,
                kind: row.kind,
                meter: row.meter,
                model: row.model,
                prompt_tokens: Number(row.prompt_tokens) || 0,
                completion_tokens: Number(row.completion_tokens) || 0,
                total_tokens: Number(row.total_tokens) || 0,
                cost_usd: Number(row.cost_basis_usd) || 0,
                currency: row.currency,
                charge: Number(row.charge) || 0,
                charge_usd: Number(row.charge_usd) || 0,
                invoice_id: row.invoice_id,
                occurred_at: row.occurred_at,
            })),
        };

        const filename = `end-user-usage-${projectId.slice(0, 8)}-${period}-${dateStr}.json`;

        return new NextResponse(JSON.stringify(jsonPayload, null, 2), {
            headers: {
                "Content-Type": "application/json; charset=utf-8",
                "Content-Disposition": `attachment; filename="${filename}"`,
            },
        });
    } catch (error) {
        console.error("[EndUserBilling] Export error:", error);
        return NextResponse.json(
            { error: "Failed to export usage data" },
            { status: 500 }
        );
    }
}
