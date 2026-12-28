import { createPrismaBlockedCustomersDeps } from "@/lib/orders-service";
import { createBlockedCustomerItemHandler } from "./handler";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const { unblock } = createPrismaBlockedCustomersDeps();
  return createBlockedCustomerItemHandler(unblock).DELETE(request, id);
}
