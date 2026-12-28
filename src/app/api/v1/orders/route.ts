import { notifySellerOfOrder } from "@/lib/order-push";
import { after } from "next/server";
import {
  createPrismaCheckoutDeps,
  createPrismaListOrdersDeps,
} from "@/lib/orders-service";
import { createOrdersHandler } from "./handler";

export async function GET(request: Request) {
  return createOrdersHandler({
    listDeps: createPrismaListOrdersDeps(),
    createDeps: createPrismaCheckoutDeps(),
  }).GET(request);
}

export async function POST(request: Request) {
  return createOrdersHandler({
    listDeps: createPrismaListOrdersDeps(),
    createDeps: createPrismaCheckoutDeps(),
    notifySeller: notifySellerOfOrder,
    scheduleAfter: after,
  }).POST(request);
}
