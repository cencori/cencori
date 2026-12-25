import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateTensorBillingRequest } from "@/lib/tensor-billing";
import { readOrder } from "@/lib/tensor-orders";

const json = (body: unknown, status = 200) => NextResponse.json(body, { headers: noStoreHeaders(), status });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Where one of their orders is, for its card in the chat. */
export async function GET(request: NextRequest, context: { params: Promise<{ orderId: string }> }) {
  const session = await authenticateTensorBillingRequest(request);
  if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
  const { orderId } = await context.params;
  if (!UUID.test(orderId)) return json({ error: "There is no such order." }, 404);
  try {
    const order = await readOrder(session.admin, session.user.id, orderId);
    return order ? json({ order }) : json({ error: "There is no such order." }, 404);
  } catch (error) {
    console.error("[Tensor Orders] Reading an order failed", error);
    return json({ error: "The order could not be read just now." }, 503);
  }
}
