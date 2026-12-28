import { cacheLife, cacheTag } from "next/cache";
import { loadStorefront, type PublicStorefrontDto } from "./storefront-query";
export * from "./storefront-query";

/**
 * Cached server-only query for public `/store/[slug]` pages.
 * Keeps `auth()` completely out of the page so WhatsApp link-preview crawlers get fast cache hits.
 */
export async function getCachedPublicStorefront(
  slug: string
): Promise<PublicStorefrontDto | null> {
  "use cache";
  cacheTag(`store-${slug}`);
  cacheLife("minutes");

  return loadStorefront(slug);
}
