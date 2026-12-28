import { getOrderById, type GetOrderByIdDeps } from "@/lib/orders-service";
import { jsonNoStore, toOrderErrorResponse } from "../handler";

export function createOrderDetailHandler(deps: GetOrderByIdDeps) {
  return {
    async GET(_request: Request, orderId: string) {
      try {
        const result = await getOrderById(deps, orderId);
        return jsonNoStore(result, 200);
      } catch (err) {
        return toOrderErrorResponse(err, { noStore: true });
      }
    },
  };
}
