import { createPrismaOrderTransitionDeps } from "@/lib/orders-service";
import { createOrderMarkPaidHandler } from "./handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return createOrderMarkPaidHandler(
    createPrismaOrderTransitionDeps().markPaid
  ).POST(request, id);
}
