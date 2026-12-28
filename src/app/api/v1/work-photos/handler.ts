import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import { stripInvisibleUnicode } from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";
import { MAX_WORK_PHOTOS_PER_SELLER, validateImageKeyOwnership } from "@/lib/media";

const cleanText = (min: number, max: number) =>
  z
    .string()
    .transform((s) => stripInvisibleUnicode(s).trim())
    .pipe(z.string().min(min).max(max));

const optionalCleanText = (max: number) =>
  z
    .string()
    .transform((s) => stripInvisibleUnicode(s).trim())
    .pipe(z.string().max(max));

const WorkPhotoCreateSchema = z
  .object({
    imageKey: cleanText(1, 260),
    caption: optionalCleanText(200).optional().default(""),
  })
  .strip();

export class WorkPhotoCapReachedError extends Error {
  constructor(message?: string) {
    super(message ?? `Maximum ${MAX_WORK_PHOTOS_PER_SELLER} work photos allowed per shop`);
    this.name = "WorkPhotoCapReachedError";
  }
}

export interface SellerStorefrontForGallery {
  id: string;
  userId: string;
  slug: string;
  isActive?: boolean;
  user?: { deletedAt?: Date | null };
}

export function createWorkPhotosHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  getSellerStorefront: (clerkUserId: string) => Promise<SellerStorefrontForGallery | null>;
  listWorkPhotos: (storefrontId: string) => Promise<unknown[]>;
  storageObjectExists: (key: string) => Promise<boolean>;
  countWorkPhotos?: (storefrontId: string) => Promise<number>;
  insertWorkPhoto?: (input: {
    storefrontId: string;
    imageKey: string;
    caption: string;
  }) => Promise<unknown>;
  createWorkPhotoWithCapCheck?: (input: {
    storefrontId: string;
    imageKey: string;
    caption: string;
  }) => Promise<unknown>;
  revalidateStore: (slug: string) => void;
}) {
  return {
    async GET() {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }

        const storefront = await deps.getSellerStorefront(authUser.clerkUserId);
        if (!storefront) {
          return NextResponse.json(
            { error: "Create your business profile before managing your work gallery" },
            { status: 400 }
          );
        }
        if (storefront.isActive === false || storefront.user?.deletedAt) {
          return NextResponse.json(
            { error: "Storefront has been deactivated" },
            { status: 403 }
          );
        }

        const workPhotos = await deps.listWorkPhotos(storefront.id);
        return NextResponse.json(
          { workPhotos },
          { status: 200, headers: { "Cache-Control": "private, no-store" } }
        );
      } catch (err) {
        return toStructuredErrorResponse(err);
      }
    },

    async POST(request: Request) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }

        const storefront = await deps.getSellerStorefront(authUser.clerkUserId);
        if (!storefront) {
          return NextResponse.json(
            { error: "Create your business profile before adding work photos" },
            { status: 400 }
          );
        }
        if (storefront.isActive === false || storefront.user?.deletedAt) {
          return NextResponse.json(
            { error: "Storefront has been deactivated" },
            { status: 403 }
          );
        }

        let rawJson: unknown;
        try {
          rawJson = await request.json();
        } catch {
          return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
        }

        const parsed = WorkPhotoCreateSchema.safeParse(rawJson);
        if (!parsed.success) {
          return NextResponse.json(
            { error: parsed.error.issues[0]?.message || "Invalid work photo data" },
            { status: 400 }
          );
        }

        const data = parsed.data;
        try {
          validateImageKeyOwnership(data.imageKey, storefront.userId, "gallery");
        } catch (err) {
          return NextResponse.json(
            { error: err instanceof Error ? err.message : "Invalid image key" },
            { status: 400 }
          );
        }

        if (!(await deps.storageObjectExists(data.imageKey))) {
          return NextResponse.json(
            { error: "Uploaded gallery image not found in storage" },
            { status: 400 }
          );
        }

        const payload = {
          storefrontId: storefront.id,
          imageKey: data.imageKey,
          caption: data.caption,
        };

        let workPhoto: unknown;
        if (deps.createWorkPhotoWithCapCheck) {
          try {
            workPhoto = await deps.createWorkPhotoWithCapCheck(payload);
          } catch (err) {
            if (err instanceof WorkPhotoCapReachedError) {
              return NextResponse.json({ error: err.message }, { status: 400 });
            }
            throw err;
          }
        } else {
          const currentCount = deps.countWorkPhotos
            ? await deps.countWorkPhotos(storefront.id)
            : 0;
          if (currentCount >= MAX_WORK_PHOTOS_PER_SELLER) {
            return NextResponse.json(
              {
                error: `Maximum ${MAX_WORK_PHOTOS_PER_SELLER} work photos allowed per shop`,
              },
              { status: 400 }
            );
          }
          if (!deps.insertWorkPhoto) {
            throw new Error("insertWorkPhoto dependency is required");
          }
          workPhoto = await deps.insertWorkPhoto(payload);
        }

        deps.revalidateStore(storefront.slug);
        return NextResponse.json({ workPhoto }, { status: 201 });
      } catch (err) {
        return toStructuredErrorResponse(err);
      }
    },
  };
}
