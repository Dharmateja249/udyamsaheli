import { getAuthUserFromClerk, upsertUserFromAuth } from "@/lib/auth";
import { ORDER_CAPS } from "@/lib/domain";
import { consumeAtomicRateLimit } from "@/lib/rate-limit";
import { uploadToSupabaseStorage } from "@/lib/storage";
import { createUploadImageHandler } from "./handler";

export const POST = createUploadImageHandler({
  getAuthUser: getAuthUserFromClerk,
  upsertUser: upsertUserFromAuth,
  consumeUploadQuota: (userId) =>
    consumeAtomicRateLimit({
      key: `upload:${userId}`,
      limit: ORDER_CAPS.MAX_UPLOAD_PER_USER_PER_HOUR,
      windowSeconds: 3600,
    }),
  uploadToStorage: uploadToSupabaseStorage,
});
