import { revalidatePath, revalidateTag } from "next/cache";
import { createPrismaOrderTransitionDeps } from "@/lib/orders-service";
import { createOrderCompleteHandler } from "./handler";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const { complete } = createPrismaOrderTransitionDeps({
    revalidateStore: (slug) => {
      revalidateTag(`store-${slug}`, { expire: 0 });
      revalidatePath(`/store/${slug}`);
    },
  });
  return createOrderCompleteHandler(complete).POST(request, id);
}
