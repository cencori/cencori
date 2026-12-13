import { describe, expect, it } from 'vitest';
import { runPlatformUsage } from '@/lib/embedded/run-execution';
import { sessionTurnPlatformUsage } from '@/lib/gateway/session-engine';
import { mcpToolPlatformUsage } from '@/lib/embedded/agent-mcp';

describe('runtime platform usage', () => {
    it('charges a run once, keyed by its id', () => {
        expect(runPlatformUsage({ project_id: 'p1', agent_id: 'a1' }, 'r1', 'o1', 'pro')).toEqual({
            organizationId: 'o1', meter: 'runtime.runs', reference: 'run:r1', endpoint: 'runs.execute',
            detail: 'a1', projectId: 'p1', tier: 'pro',
        });
    });

    it('charges a run started by a parent run as a delegation', () => {
        const usage = runPlatformUsage({ project_id: 'p1', agent_id: 'a1', parent_run_id: 'r0' }, 'r1', 'o1', 'free');
        expect(usage.meter).toBe('runtime.delegations');
        expect(usage.endpoint).toBe('runs.delegate');
        expect(usage.reference).toBe('run:r1');
    });

    it('keys a session turn by session and turn number', () => {
        const usage = sessionTurnPlatformUsage({ organizationId: 'o1', projectId: 'p1', apiKeyId: 'k1' }, 'pro', 's1', 3);
        expect(usage).toMatchObject({ meter: 'runtime.sessions', reference: 'turn:s1:3', apiKeyId: 'k1', projectId: 'p1' });
    });

    it('names an MCP tool call after its server', () => {
        const usage = mcpToolPlatformUsage({ name: 'Linear Issues' }, 'o1', 'p1', 'mcp:x');
        expect(usage).toMatchObject({ meter: 'apps.tool_calls', endpoint: 'apps/linear-issues', detail: 'linear-issues', reference: 'mcp:x' });
        expect(mcpToolPlatformUsage({ url: 'https://mcp.example.com/sse' }, 'o1', null, 'r').endpoint).toBe('apps/mcp-example-com');
        expect(mcpToolPlatformUsage({}, 'o1', null, 'r').endpoint).toBe('apps/mcp');
    });
});
