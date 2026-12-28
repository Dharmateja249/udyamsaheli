import { createPrismaOrderTransitionDeps } from "@/lib/orders-service";
import { createOrderReadyHandler } from "./handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return createOrderReadyHandler(createPrismaOrderTransitionDeps().ready).POST(
    request,
    id
  );
}
