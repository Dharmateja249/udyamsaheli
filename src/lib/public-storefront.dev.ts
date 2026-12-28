import { cache } from "react";
import { loadStorefront } from "./storefront-query";

// Share one query between metadata and the page for this request only.
export const getCachedPublicStorefront = cache(loadStorefront);
