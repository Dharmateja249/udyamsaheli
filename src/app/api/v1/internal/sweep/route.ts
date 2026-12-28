import { notifySellerOfOrder } from "@/lib/order-push";
import { retryGalleryModeration } from "@/lib/gallery-moderation";
import { createPrismaInternalSweepDeps } from "@/lib/orders-service";
import { createInternalSweepHandler } from "./handler";

export async function POST(request: Request) {
  const response = await createInternalSweepHandler(createPrismaInternalSweepDeps())(request);
  if (response.ok) {
    const claimed = await notifySellerOfOrder().catch(() => -1);
    response.headers.set("X-Push-Claims", String(claimed));
    const failed = await retryGalleryModeration().catch(() => {
      console.warn("Gallery retry queue unavailable");
      return -1;
    });
    response.headers.set("X-Gallery-Sync-Failures", String(failed));
    if (failed !== 0) console.warn("Gallery moderation retry failures", failed);
  }
  return response;
}
