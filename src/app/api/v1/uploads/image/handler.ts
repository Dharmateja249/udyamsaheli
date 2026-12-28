import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import type { AuthUser } from "@/lib/auth";
import { toStructuredErrorResponse } from "@/lib/http";
import {
  getOpaqueSellerFolder,
  MAX_UPLOAD_BYTES,
  processUploadedImage,
  type UploadPurpose,
} from "@/lib/media";

const ALLOWED_PURPOSES = new Set<UploadPurpose>(["cover", "product", "gallery"]);
const MAX_MULTIPART_CONTENT_LENGTH = MAX_UPLOAD_BYTES + 1024 * 1024; // 6 MB envelope

export function createUploadImageHandler(deps: {
  getAuthUser: () => Promise<AuthUser | null>;
  upsertUser: (authUser: AuthUser) => Promise<{ id: string }>;
  consumeUploadQuota?: (userId: string) => Promise<boolean>;
  uploadToStorage: (params: {
    key: string;
    buffer: Buffer;
    contentType: string;
    cacheControl: string;
  }) => Promise<void>;
}) {
  return async function POST(request: Request) {
    try {
      const authUser = await deps.getAuthUser();
      if (!authUser) {
        return NextResponse.json({ error: "Authentication required" }, { status: 401 });
      }

      const contentLengthHeader = request.headers.get("content-length");
      if (contentLengthHeader) {
        const len = Number(contentLengthHeader);
        if (Number.isFinite(len) && len > MAX_MULTIPART_CONTENT_LENGTH) {
          return NextResponse.json(
            { error: "Image payload exceeds maximum upload size (5 MB)" },
            { status: 413 }
          );
        }
      }

      const user = await deps.upsertUser(authUser);

      if (deps.consumeUploadQuota && !(await deps.consumeUploadQuota(user.id))) {
        return NextResponse.json(
          { error: "Hourly image upload limit reached. Please wait before uploading more." },
          { status: 429 }
        );
      }

      let formData: FormData;
      try {
        if (!request.body) throw new Error("Missing image");
        const reader = request.body.getReader();
        let size = 0;
        const chunks: Uint8Array[] = [];
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_MULTIPART_CONTENT_LENGTH) {
              await reader.cancel();
              return NextResponse.json({ error: "Image payload too large" }, { status: 413 });
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        formData = await new Response(Buffer.concat(chunks), {
          headers: { "content-type": request.headers.get("content-type") ?? "" },
        }).formData();
      } catch {
        return NextResponse.json({ error: "Invalid multipart form data" }, { status: 400 });
      }

      const purposeRaw = String(formData.get("purpose") || "product");
      if (!ALLOWED_PURPOSES.has(purposeRaw as UploadPurpose)) {
        return NextResponse.json({ error: "Invalid upload purpose" }, { status: 400 });
      }
      const purpose = purposeRaw as UploadPurpose;

      const file = formData.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ error: "Image file is required" }, { status: 400 });
      }
      if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: "Image size must be under 5 MB" },
          { status: 400 }
        );
      }

      const rawBuf = Buffer.from(await file.arrayBuffer());
      let processed: Awaited<ReturnType<typeof processUploadedImage>>;
      try {
        processed = await processUploadedImage(rawBuf, purpose);
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? err.message : "Invalid image file" },
          { status: 400 }
        );
      }

      const opaqueFolder = getOpaqueSellerFolder(user.id);
      const key = `sellers/${opaqueFolder}/${purpose}/${randomUUID()}.${processed.ext}`;

      await deps.uploadToStorage({
        key,
        buffer: processed.buffer,
        contentType: processed.contentType,
        cacheControl: purpose === "gallery" ? "0" : "31536000",
      });

      return NextResponse.json(
        { imageKey: key, contentType: processed.contentType },
        { status: 201 }
      );
    } catch (err) {
      return toStructuredErrorResponse(err, "Image upload temporarily unavailable");
    }
  };
}
