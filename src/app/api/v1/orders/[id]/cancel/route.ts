import { createPrismaOrderTransitionDeps } from "@/lib/orders-service";
import { createOrderCancelHandler } from "./handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return createOrderCancelHandler(createPrismaOrderTransitionDeps().cancel).POST(
    request,
    id
  );
}
