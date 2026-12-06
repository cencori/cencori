/**
 * `/v1/responses` onto the gateway engine (lib/gateway/engine.ts), in the Responses wire.
 */

import {
    runGatewayEngine,
    type GatewayEngineParams,
    type GatewayEngineResult,
} from '@/lib/gateway/engine';

export type {
    ResponseFormat,
    ResponseInputItem,
    ResponsesTool,
    ResponsesRequest,
    ResponsesUsage,
    ResponsesOutputItem,
    ResponsesResponse,
} from '@/lib/gateway/engine';
export { promptCacheKey } from '@/lib/gateway/engine';

export type V1ResponseExecuteResult = GatewayEngineResult;

export function runV1ResponsesExecution(
    params: Omit<GatewayEngineParams, 'wire'>
): Promise<V1ResponseExecuteResult> {
    return runGatewayEngine({ ...params, wire: 'responses' });
}
