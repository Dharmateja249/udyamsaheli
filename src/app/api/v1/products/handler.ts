import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthUser } from "@/lib/auth";
import { stripInvisibleUnicode } from "@/lib/domain";
import { toStructuredErrorResponse } from "@/lib/http";
import { MAX_PRODUCTS_PER_SELLER, validateImageKeyOwnership } from "@/lib/media";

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

const ProductCreateSchema = z
  .object({
    title: cleanText(2, 100),
    description: optionalCleanText(500).optional().default(""),
    pricePaise: z.number().int().min(100).max(10_000_000),
    unit: cleanText(1, 30).optional().default("piece"),
    imageKey: z.string().trim().max(260).nullable().optional().default(null),
    inStock: z.boolean().optional().default(true),
    isMadeToOrder: z.boolean().optional().default(false),
  })
  .strip();

const ProductUpdateSchema = z
  .object({
    title: cleanText(2, 100).optional(),
    description: optionalCleanText(500).optional(),
    pricePaise: z.number().int().min(100).max(10_000_000).optional(),
    unit: cleanText(1, 30).optional(),
    imageKey: z.string().trim().max(260).nullable().optional(),
    inStock: z.boolean().optional(),
    isMadeToOrder: z.boolean().optional(),
  })
  .strip()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "Provide at least one product field to update",
  });

export class ProductCapReachedError extends Error {
  constructor() {
    super(`Maximum ${MAX_PRODUCTS_PER_SELLER} active products allowed per shop`);
    this.name = "ProductCapReachedError";
  }
}

export function createProductHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  getSellerStorefront: (clerkUserId: string) => Promise<{
    id: string;
    userId: string;
    slug: string;
    isActive?: boolean;
  } | null>;
  countActiveProducts?: (storefrontId: string) => Promise<number>;
  storageObjectExists: (key: string) => Promise<boolean>;
  insertProduct: (input: {
    storefrontId: string;
    title: string;
    description: string;
    pricePaise: number;
    unit: string;
    imageKey: string | null;
    inStock: boolean;
    isMadeToOrder: boolean;
  }) => Promise<unknown>;
  createProductWithCapCheck?: (input: {
    storefrontId: string;
    title: string;
    description: string;
    pricePaise: number;
    unit: string;
    imageKey: string | null;
    inStock: boolean;
    isMadeToOrder: boolean;
  }) => Promise<unknown>;
  revalidateStore: (slug: string) => void;
}) {
  return async function POST(request: Request) {
    try {
      const authUser = await deps.getAuthUser();
      if (!authUser) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      const storefront = await deps.getSellerStorefront(authUser.clerkUserId);
      if (!storefront) {
        return NextResponse.json(
          { error: "Create your business profile before adding products" },
          { status: 400 }
        );
      }
      if (storefront.isActive === false) {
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

      const parsed = ProductCreateSchema.safeParse(rawJson);
      if (!parsed.success) {
        return NextResponse.json(
          { error: parsed.error.issues[0]?.message || "Invalid product data" },
          { status: 400 }
        );
      }

      const data = parsed.data;
      if (data.imageKey) {
        try {
          validateImageKeyOwnership(data.imageKey, storefront.userId, "product");
        } catch (err) {
          return NextResponse.json(
            { error: err instanceof Error ? err.message : "Invalid image key" },
            { status: 400 }
          );
        }
        if (!(await deps.storageObjectExists(data.imageKey))) {
          return NextResponse.json(
            { error: "Uploaded product image not found in storage" },
            { status: 400 }
          );
        }
      }

      const payload = {
        storefrontId: storefront.id,
        title: data.title,
        description: data.description,
        pricePaise: data.pricePaise,
        unit: data.unit,
        imageKey: data.imageKey,
        inStock: data.inStock,
        isMadeToOrder: data.isMadeToOrder,
      };

      let product: unknown;
      if (deps.createProductWithCapCheck) {
        try {
          product = await deps.createProductWithCapCheck(payload);
        } catch (err) {
          if (err instanceof ProductCapReachedError) {
            return NextResponse.json({ error: err.message }, { status: 400 });
          }
          throw err;
        }
      } else {
        const activeCount = deps.countActiveProducts
          ? await deps.countActiveProducts(storefront.id)
          : 0;
        if (activeCount >= MAX_PRODUCTS_PER_SELLER) {
          return NextResponse.json(
            { error: `Maximum ${MAX_PRODUCTS_PER_SELLER} active products allowed per shop` },
            { status: 400 }
          );
        }
        product = await deps.insertProduct(payload);
      }

      deps.revalidateStore(storefront.slug);
      return NextResponse.json({ product }, { status: 201 });
    } catch (err) {
      return toStructuredErrorResponse(err);
    }
  };
}

export function createProductItemHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  getProductWithStore: (productId: string) => Promise<{
    id: string;
    imageKey: string | null;
    deletedAt: Date | null;
    storefront: {
      id: string;
      userId: string;
      slug: string;
      isActive?: boolean;
      user: { clerkUserId: string; deletedAt?: Date | null };
    };
  } | null>;
  storageObjectExists: (key: string) => Promise<boolean>;
  isImageKeyReferenced?: (key: string, excludeProductId: string) => Promise<boolean>;
  hasHistoricalOrders?: (productId: string) => Promise<boolean>;
  updateProduct: (
    productId: string,
    data: z.infer<typeof ProductUpdateSchema>
  ) => Promise<unknown>;
  softDeleteProduct: (productId: string) => Promise<void>;
  removeFromStorage: (key: string) => Promise<void>;
  revalidateStore: (slug: string) => void;
}) {
  return {
    async PUT(request: Request, productId: string) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }

        const existing = await deps.getProductWithStore(productId);
        if (!existing || existing.deletedAt) {
          return NextResponse.json({ error: "Product not found" }, { status: 404 });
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

        let rawJson: unknown;
        try {
          rawJson = await request.json();
        } catch {
          return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
        }

        const parsed = ProductUpdateSchema.safeParse(rawJson);
        if (!parsed.success) {
          return NextResponse.json(
            { error: parsed.error.issues[0]?.message || "Invalid product data" },
            { status: 400 }
          );
        }

        const data = parsed.data;
        if (data.imageKey) {
          try {
            validateImageKeyOwnership(data.imageKey, existing.storefront.userId, "product");
          } catch (err) {
            return NextResponse.json(
              { error: err instanceof Error ? err.message : "Invalid image key" },
              { status: 400 }
            );
          }
          if (!(await deps.storageObjectExists(data.imageKey))) {
            return NextResponse.json(
              { error: "Uploaded product image not found in storage" },
              { status: 400 }
            );
          }
        }

        const updated = await deps.updateProduct(productId, data);

        const imageChangedOrRemoved =
          data.imageKey !== undefined && data.imageKey !== existing.imageKey;
        if (existing.imageKey && imageChangedOrRemoved) {
          const stillReferenced = deps.isImageKeyReferenced
            ? await deps.isImageKeyReferenced(existing.imageKey, productId)
            : false;
          if (!stillReferenced) {
            await deps.removeFromStorage(existing.imageKey).catch(() => undefined);
          }
        }

        deps.revalidateStore(existing.storefront.slug);
        return NextResponse.json({ product: updated }, { status: 200 });
      } catch (err) {
        return toStructuredErrorResponse(err);
      }
    },

    async DELETE(_request: Request, productId: string) {
      try {
        const authUser = await deps.getAuthUser();
        if (!authUser) {
          return NextResponse.json({ error: "Authentication required" }, { status: 401 });
        }

        const existing = await deps.getProductWithStore(productId);
        if (!existing || existing.deletedAt) {
          return NextResponse.json({ error: "Product not found" }, { status: 404 });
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

        await deps.softDeleteProduct(productId);

        if (existing.imageKey) {
          const [stillReferenced, usedInOrders] = await Promise.all([
            deps.isImageKeyReferenced
              ? deps.isImageKeyReferenced(existing.imageKey, productId)
              : Promise.resolve(false),
            deps.hasHistoricalOrders
              ? deps.hasHistoricalOrders(productId)
              : Promise.resolve(false),
          ]);
          if (!stillReferenced && !usedInOrders) {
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
