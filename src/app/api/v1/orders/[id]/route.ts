import { createPrismaGetOrderDeps } from "@/lib/orders-service";
import { createOrderDetailHandler } from "./handler";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  return createOrderDetailHandler(createPrismaGetOrderDeps()).GET(request, id);
}
