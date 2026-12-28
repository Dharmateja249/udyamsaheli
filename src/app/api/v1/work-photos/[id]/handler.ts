import { NextResponse } from "next/server";
import type { AuthUser } from "@/lib/auth";
import { toStructuredErrorResponse } from "@/lib/http";

function isPrismaNotFoundError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2025"
  );
}

export function createWorkPhotoItemHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  getWorkPhotoWithStore: (photoId: string) => Promise<{
    id: string;
    imageKey: string;
    storefront: {
      id: string;
      userId: string;
      slug: string;
      isActive?: boolean;
      user: { clerkUserId: string; deletedAt?: Date | null };
    };
  } | null>;
  deleteWorkPhoto: (photoId: string) => Promise<void>;
  isImageKeyReferenced?: (key: string, excludeWorkPhotoId: string) => Promise<boolean>;
  removeFromStorage: (key: string) => Promise<void>;
  revalidateStore: (slug: string) => void;
}) {
  return {
    async DELETE(_request: Request, photoId: string) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }

        const existing = await deps.getWorkPhotoWithStore(photoId);
        if (!existing) {
          return NextResponse.json({ error: "Work photo not found" }, { status: 404 });
        }
        if (existing.storefront.user.clerkUserId !== authUser.clerkUserId) {
          return NextResponse.json({ error: "Forbidden" }, { status: 403 });
        }
        if (existing.storefront.isActive === false || existing.storefront.user.deletedAt) {
          return NextResponse.json(
            { error: "Storefront has been deactivated" },
            { status: 403 }
          );
        }

        try {
          await deps.deleteWorkPhoto(photoId);
        } catch (err) {
          if (isPrismaNotFoundError(err)) {
            return NextResponse.json({ error: "Work photo not found" }, { status: 404 });
          }
          throw err;
        }

        if (existing.imageKey) {
          const stillReferenced = deps.isImageKeyReferenced
            ? await deps.isImageKeyReferenced(existing.imageKey, photoId)
            : false;
          if (!stillReferenced) {
            await deps.removeFromStorage(existing.imageKey).catch(() => undefined);
          }
        }

        deps.revalidateStore(existing.storefront.slug);
        return NextResponse.json({ ok: true }, { status: 200 });
      } catch (err) {
        return toStructuredErrorResponse(err);
      }
    },
  };
}
