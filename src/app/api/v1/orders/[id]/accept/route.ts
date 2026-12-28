import { createPrismaOrderTransitionDeps } from "@/lib/orders-service";
import { createOrderAcceptHandler } from "./handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return createOrderAcceptHandler(createPrismaOrderTransitionDeps().accept).POST(
    request,
    id
  );
}
