import { NextResponse } from "next/server";
import {
  OrderServiceError,
  createOrder,
  listOrders,
  type CreateOrderDeps,
  type ListOrdersDeps,
} from "@/lib/orders-service";
import { toStructuredErrorResponse } from "@/lib/http";

export const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" } as const;

export function isPrismaNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2025"
  );
}

export function jsonNoStore(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

export function toOrderErrorResponse(
  err: unknown,
  options?: { noStore?: boolean; fallbackMessage?: string }
): NextResponse {
  let res: NextResponse;
  if (err instanceof OrderServiceError) {
    res = NextResponse.json(
      err.code ? { error: err.message, code: err.code } : { error: err.message },
      { status: err.status }
    );
  } else {
    res = toStructuredErrorResponse(err, options?.fallbackMessage);
  }

  if (options?.noStore) {
    res.headers.set("Cache-Control", "private, no-store");
  }
  return res;
}

export interface OrdersHandlerDeps {
  listDeps: ListOrdersDeps;
  createDeps: CreateOrderDeps;
  notifySeller?: (orderId: string) => Promise<unknown>;
  scheduleAfter?: (task: () => Promise<void> | void) => void;
}

export function createOrdersHandler(deps: OrdersHandlerDeps) {
  return {
    async GET(request: Request) {
      try {
        const url = new URL(request.url);
        const sp = url.searchParams;
        const queryInput = {
          role: sp.get("role") ?? undefined,
          status: sp.get("status") ?? undefined,
          limit: sp.get("limit") ?? undefined,
          cursor: sp.get("cursor") ?? undefined,
        };

        const result = await listOrders(deps.listDeps, queryInput);
        return jsonNoStore(result, 200);
      } catch (err) {
        if (isPrismaNotFoundError(err)) {
          return jsonNoStore({ orders: [], nextCursor: null }, 200);
        }
        return toOrderErrorResponse(err, { noStore: true });
      }
    },

    async POST(request: Request) {
      try {
        let rawJson: unknown;
        try {
          rawJson = await request.json();
        } catch {
          return NextResponse.json(
            { error: "Invalid JSON payload" },
            { status: 400 }
          );
        }

        const result = await createOrder(deps.createDeps, rawJson);

        if (result.status === 201 && !result.isReplay && deps.notifySeller) {
          const notify = deps.notifySeller;
          const task = async () => {
            try {
              await notify(result.order.id);
            } catch {
              // The order already committed. Don't expose subscription data or fail checkout.
              console.warn("Seller browser notification failed");
            }
          };
          try {
            if (deps.scheduleAfter) deps.scheduleAfter(task);
            else void task();
          } catch {
            void task();
          }
        }

        return jsonNoStore({ order: result.order }, result.status);
      } catch (err) {
        return toOrderErrorResponse(err);
      }
    },
  };
}
