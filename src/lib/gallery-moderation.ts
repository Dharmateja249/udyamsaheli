import { prisma } from "@/lib/prisma";
import { syncGalleryObject } from "@/lib/storage";

// A pending row survives provider outages and a crash after the storage move.
export async function syncGalleryVisibility(photoId: string) {
  await prisma.$transaction(async (tx) => {
    const acquired = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "work_photos" WHERE id = ${photoId} FOR UPDATE
    `;
    if (!acquired.length) return;
    const photo = await tx.workPhoto.findUnique({ where: { id: photoId } });
    if (!photo?.mediaSyncPending) return;
    // When historical records share a key, a single moderation hold wins.
    const hidden = photo.isHidden || Boolean(await tx.workPhoto.findFirst({
      where: { imageKey: photo.imageKey, isHidden: true },
      select: { id: true },
    }));
    await syncGalleryObject(photo.imageKey, hidden);
    await tx.workPhoto.update({
      where: { id: photoId },
      data: { mediaSyncPending: false },
    });
  }, { timeout: 15_000 });
}

export async function retryGalleryModeration() {
  const pending = await prisma.workPhoto.findMany({
    where: { mediaSyncPending: true },
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 10,
  });
  let failed = 0;
  // Process two storage operations at a time to leave connections for checkout.
  for (let index = 0; index < pending.length; index += 2) {
    const batch = pending.slice(index, index + 2);
    const results = await Promise.allSettled(batch.map(({ id }) => syncGalleryVisibility(id)));
    failed += results.filter((result) => result.status === "rejected").length;
  }
  return failed;
}
