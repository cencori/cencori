import type { createAdminClient } from '@/lib/supabaseAdmin';
import { checkInputSecurity, type SecurityCheckResult } from '@/lib/safety/multi-layer-check';
import { getProjectSecurityConfig } from '@/lib/safety/utils';
import { keepsNoText } from '@/lib/gateway/zero-retention';
import { hidePIIInMessages } from '@/lib/safety/pii-redaction';
import { triggerSecurityWebhook } from '@/lib/webhooks';
import type { SubscriptionTier } from '@/lib/entitlements';
import type { UnifiedMessage } from '@/lib/providers/base';
import {
    applyCustomRulesToUserMessages,
    type CustomRulesPipelineResult,
} from '@/lib/gateway/custom-rules';
import type { GatewayGuardBlock, GatewayInputPipelineResult } from '@/lib/gateway/guard-types';
import { enforcePolicies, applyPolicyRedactions, type PolicyRedaction } from '@/lib/governance/policy-enforcement';

type SupabaseAdmin = ReturnType<typeof createAdminClient>;

export type RunGatewayInputPipelineParams = {
    supabase: SupabaseAdmin;
    projectId: string;
    apiKeyId?: string | null;
    environment?: string;
    tier: SubscriptionTier;
    messages: UnifiedMessage[];
    endUserId?: string | null;
    /** Set to enable policy-as-code enforcement (PRD M1.2). Omit = policy skipped. */
    organizationId?: string | null;
    model?: string | null;
    region?: string | null;
};

/** Records that PII was hidden. `inputText` is the text with it already hidden: the record must not keep it either. */
async function logHiddenPII(
    supabase: SupabaseAdmin,
    params: RunGatewayInputPipelineParams,
    inputSecurity: SecurityCheckResult,
    inputText: string
) {
    const description = `Hid PII: ${inputSecurity.reasons.map((r) => r.replace(/^\[PII\] /, '')).join(', ')}`;
    const { error } = await supabase.from('security_incidents').insert({
        project_id: params.projectId,
        api_key_id: params.apiKeyId ?? null,
        environment: params.environment || 'production',
        incident_type: 'pii_input',
        severity: 'high',
        description,
        input_text: keepsNoText(params.projectId) ? null : inputText,
        risk_score: 1,
        action_taken: 'redacted',
        end_user_id: params.endUserId ?? null,
        blocked_at: 'input',
        detection_method: 'pii',
    });
    if (error) {
        console.error('[SECURITY] Failed to log incident:', error);
    }

    void triggerSecurityWebhook(params.projectId, {
        incident_type: 'pii_input',
        severity: 'high',
        description,
        end_user_id: params.endUserId || undefined,
    });
}

async function logCustomRuleBlock(
    supabase: SupabaseAdmin,
    projectId: string,
    environment: string | undefined,
    ruleName: string,
    inputText: string
) {
    const { error } = await supabase.from('security_incidents').insert({
        project_id: projectId,
        environment: environment || 'production',
        incident_type: 'data_rule_block',
        severity: 'high',
        risk_score: 0.8,
        description: `Blocked by data rule: ${ruleName}`,
        input_text: keepsNoText(projectId) ? null : inputText.substring(0, 500),
        blocked_at: 'input',
        detection_method: 'custom_data_rule',
        action_taken: 'blocked',
    });
    if (error) {
        console.error('[CustomRules] Failed to log block incident:', error);
    }
}

/**
 * Shared pre-provider pipeline: opt-in PII protection on the input. PII is hidden from the model
 * and the request goes on; only a governance policy the organization wrote can refuse one.
 * Used by /api/v1/chat/completions and /api/ai/chat (and other gateway routes).
 * Custom data rules are retired (no project used them); the empty result keeps
 * downstream consumers' shape without a per-request cache lookup.
 */
export async function runGatewayInputPipeline(
    params: RunGatewayInputPipelineParams
): Promise<GatewayInputPipelineResult> {
    const lastUser = params.messages.slice().reverse().find((m) => m.role === 'user');
    const inputText = lastUser?.content || '';

    const securityConfig = await getProjectSecurityConfig(
        params.supabase,
        params.projectId,
        params.tier
    );
    const customRules: CustomRulesPipelineResult = {
        rules: [],
        inputResult: { content: inputText, wasProcessed: false, matchedRules: [], shouldBlock: false },
    };

    const inputSecurity = checkInputSecurity(inputText, params.messages, securityConfig);
    const hidesPII = securityConfig.enabled === true && securityConfig.filterPII !== false;
    let messages = params.messages;
    let tokenMap = customRules.inputResult.tokenMap;
    let safeInputText = inputText;

    if (hidesPII) {
        const hidden = new Map(tokenMap ?? []);
        messages = hidePIIInMessages(messages, hidden, params.projectId);
        safeInputText = messages.slice().reverse().find((m) => m.role === 'user')?.content || '';
        if (hidden.size > 0) tokenMap = hidden;
        // Once per thing the person sent: an agent's later rounds resend the same message with
        // tool results after it.
        if (!inputSecurity.safe && messages[messages.length - 1]?.role === 'user') {
            void logHiddenPII(params.supabase, params, inputSecurity, safeInputText)
                .catch((error) => console.error('[SECURITY] Failed to log incident:', error));
        }
    }

    if (customRules.inputResult.shouldBlock) {
        const blockRule = customRules.inputResult.matchedRules.find((r) => r.rule.action === 'block');
        if (blockRule) {
            await logCustomRuleBlock(
                params.supabase,
                params.projectId,
                params.environment,
                blockRule.rule.name,
                inputText
            );
        }
        const matchedRuleNames = customRules.inputResult.matchedRules
            .filter((r) => r.rule.action === 'block')
            .map((r) => r.rule.name);
        const block: GatewayGuardBlock = {
            ok: false,
            status: 403,
            code: 'data_rule_block',
            message: 'Request blocked by data rule',
            assistantMessage:
                'This request contains content that matches a blocked data pattern.',
            matched_rules: matchedRuleNames,
        };
        return block;
    }

    // Policy-as-code enforcement (PRD M1.2): evaluate active governance policies
    // against the request, using the security scan as signals. Blocks inline;
    // redact/tokenize directives are applied to user messages below.
    let policyRedactions: PolicyRedaction[] = [];
    let policyRoute: { region?: string; provider?: string; model?: string } | undefined;
    if (params.organizationId) {
        const enforcement = await enforcePolicies(params.supabase, {
            orgId: params.organizationId,
            projectId: params.projectId,
            direction: 'input',
            model: params.model,
            environment: params.environment,
            region: params.region,
            content: inputText,
            signals: {
                // What was found is hidden by now, so it is no longer a risk to weigh.
                risk_score: 0,
            },
            apiKeyId: params.apiKeyId,
            tier: params.tier,
        });
        if (enforcement.block) {
            const block: GatewayGuardBlock = {
                ok: false,
                status: enforcement.block.status,
                code: enforcement.block.code,
                message: enforcement.block.message,
                assistantMessage: 'This request was blocked by a governance policy.',
                reasons: enforcement.block.reasons,
            };
            return block;
        }
        policyRedactions = enforcement.redactions;
        policyRoute = enforcement.route;
    }

    if (customRules.inputResult.wasProcessed && customRules.rules.length > 0) {
        const applied = await applyCustomRulesToUserMessages(
            messages,
            customRules.rules,
            tokenMap
        );
        messages = applied.messages;
        tokenMap = applied.tokenMap;
    }

    // Apply policy redact/tokenize to user message content (reversible tokens
    // are recorded in tokenMap so a downstream deTokenize can restore them).
    if (policyRedactions.length > 0) {
        messages = messages.map((m) => {
            if (m.role !== 'user' || typeof m.content !== 'string') return m;
            const { text, tokenMap: nextMap } = applyPolicyRedactions(m.content, policyRedactions, tokenMap);
            tokenMap = nextMap;
            return { ...m, content: text };
        });
    }

    return {
        ok: true,
        messages,
        inputText: safeInputText,
        inputSecurity,
        securityEnabled: hidesPII,
        customRules,
        tokenMap,
        route: policyRoute,
    };
}
