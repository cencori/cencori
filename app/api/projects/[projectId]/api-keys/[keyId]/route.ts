import { getAuthUser } from "@/lib/auth/get-auth-user";
import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabaseServer";
import { requireApiKeyManager } from "@/lib/api-key-access";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { trackEvent } from "@/lib/track-event";
import { writeAuditLog } from "@/lib/audit-log";

export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ projectId: string; keyId: string }> }
) {
    try {
        const supabase = await createServerClient();
        const { projectId, keyId } = await params;

        const { data: { user }, error: userError } = await getAuthUser(supabase);
        if (userError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const allowed = await requireApiKeyManager(projectId, user.id);
        if (!allowed.ok) {
            return NextResponse.json({ error: allowed.error, code: allowed.code }, { status: allowed.status });
        }
        const { organizationId } = allowed.access;
        const db = createAdminClient();
        const { data: revokedKey, error: revokeError } = await db
            .from("api_keys")
            .update({ revoked_at: new Date().toISOString() })
            .eq("id", keyId)
            .eq("project_id", projectId)
            .is("revoked_at", null)
            .select()
            .single();

        if (revokeError || !revokedKey) {
            console.error("Error revoking API key:", revokeError);
            return NextResponse.json({ error: "Failed to revoke API key" }, { status: 500 });
        }

        trackEvent({ event_type: 'api_key.revoked', product: 'gateway', user_id: user.id, project_id: projectId, metadata: { key_id: keyId } });

        writeAuditLog({
            organizationId,
            projectId,
            category: 'api_key',
            action: 'revoked',
            resourceType: 'api_key',
            resourceId: keyId,
            actorId: user.id,
            actorEmail: user.email || null,
            actorIp: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null,
            actorType: 'user',
            description: `Revoked API key "${revokedKey.name}" (${revokedKey.key_prefix})`,
            metadata: { key_name: revokedKey.name, key_prefix: revokedKey.key_prefix },
        });

        return NextResponse.json({
            message: "API key revoked successfully",
            keyId: revokedKey.id,
        });
    } catch (error) {
        console.error("Unexpected error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ projectId: string; keyId: string }> }
) {
    try {
        const supabase = await createServerClient();
        const { projectId, keyId } = await params;

        const { data: { user }, error: userError } = await getAuthUser(supabase);
        if (userError || !user) {
            return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
        }
        const allowed = await requireApiKeyManager(projectId, user.id);
        if (!allowed.ok) {
            return NextResponse.json({ error: allowed.error, code: allowed.code }, { status: allowed.status });
        }
        const { organizationId } = allowed.access;
        const db = createAdminClient();

        const { error: deleteError } = await db
            .from("api_keys")
            .delete()
            .eq("id", keyId)
            .eq("project_id", projectId)
            .not("revoked_at", "is", null);

        if (deleteError) {
            console.error("Error deleting API key:", deleteError);
            return NextResponse.json({ error: "Failed to delete API key" }, { status: 500 });
        }

        trackEvent({ event_type: 'api_key.deleted', product: 'gateway', user_id: user.id, project_id: projectId, metadata: { key_id: keyId } });

        writeAuditLog({
            organizationId,
            projectId,
            category: 'api_key',
            action: 'deleted',
            resourceType: 'api_key',
            resourceId: keyId,
            actorId: user.id,
            actorEmail: user.email || null,
            actorIp: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || null,
            actorType: 'user',
            description: `Deleted API key ${keyId}`,
            metadata: { key_id: keyId },
        });

        return NextResponse.json({
            message: "API key deleted successfully",
        });
    } catch (error) {
        console.error("Unexpected error:", error);
        return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
}
