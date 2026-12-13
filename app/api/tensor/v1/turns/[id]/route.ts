import { apiFailure, apiJson, authenticateApi, readApiTurn, turnJson } from "@/lib/tensor-api";

/** GET /api/tensor/v1/turns/:id — how a turn stands: queued, running, completed or failed, and Tensor's reply. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const session = await authenticateApi(request);
    return apiJson({ turn: turnJson(await readApiTurn(session, (await context.params).id)) });
  } catch (error) {
    return apiFailure(error);
  }
}
