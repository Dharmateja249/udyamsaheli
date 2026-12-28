import { createPrismaBlockedCustomersDeps } from "@/lib/orders-service";
import { createBlockedCustomersHandler } from "./handler";

export async function GET() {
  const { list, block } = createPrismaBlockedCustomersDeps();
  return createBlockedCustomersHandler({ list, block }).GET();
}

export async function POST(request: Request) {
  const { list, block } = createPrismaBlockedCustomersDeps();
  return createBlockedCustomersHandler({ list, block }).POST(request);
}
