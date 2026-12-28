import { createHmac } from "node:crypto";
import sharp from "sharp";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_PRODUCTS_PER_SELLER = 50;
export const MAX_WORK_PHOTOS_PER_SELLER = 20;

export type UploadPurpose = "cover" | "product" | "gallery";
export type AllowedImageMime = "image/jpeg" | "image/png" | "image/webp";

const MEDIA_FOLDER_SALT =
  process.env.WHATSAPP_HMAC_SECRET || "udyamsaheli-media-folder-salt";

/** Derives an opaque folder identifier so internal User.id never appears in public URLs. */
export function getOpaqueSellerFolder(userId: string): string {
  return createHmac("sha256", MEDIA_FOLDER_SALT)
    .update(userId)
    .digest("hex")
    .slice(0, 16);
}

/** Checks magic bytes rather than trusting filename or Content-Type headers. */
export function detectImageMimeFromMagicBytes(buf: Buffer): AllowedImageMime | null {
  if (buf.length < 12) return null;

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }

  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }

  if (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }

  return null;
}

/**
 * Normalizes orientation via `.rotate()`, strips EXIF/GPS metadata, resizes to max 1200px,
 * and encodes `cover` images as 1200x630 JPEG (WhatsApp OG compatibility) or WebP otherwise.
 */
export async function processUploadedImage(
  input: Buffer,
  purpose: UploadPurpose
): Promise<{ buffer: Buffer; contentType: "image/jpeg" | "image/webp"; ext: "jpg" | "webp" }> {
  if (input.length === 0 || input.length > MAX_UPLOAD_BYTES) {
    throw new Error("Image must be between 1 byte and 5 MB");
  }

  const mime = detectImageMimeFromMagicBytes(input);
  if (!mime) {
    throw new Error("Unsupported image format. Please upload a JPEG, PNG, or WebP file.");
  }

  if (purpose === "cover") {
    const buffer = await sharp(input, { limitInputPixels: 25_000_000 })
      .rotate()
      .resize({ width: 1200, height: 630, fit: "cover", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
    return { buffer, contentType: "image/jpeg", ext: "jpg" };
  }

  const buffer = await sharp(input, { limitInputPixels: 25_000_000 })
    .rotate()
    .resize({ width: 1200, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer();
  return { buffer, contentType: "image/webp", ext: "webp" };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function validateImageKeyOwnership(
  imageKey: string,
  userId: string,
  expectedPurpose?: UploadPurpose
): void {
  if (!imageKey) {
    throw new Error("Invalid image key");
  }

  const opaqueFolder = getOpaqueSellerFolder(userId);
  const purposeGroup = expectedPurpose ?? "(cover|product|gallery)";
  const extGroup = expectedPurpose === "cover" ? "jpg" : expectedPurpose ? "webp" : "(jpg|webp)";

  const strictPattern = new RegExp(
    `^sellers/${escapeRegExp(opaqueFolder)}/${purposeGroup}/[0-9a-f-]{36}\\.${extGroup}$`
  );

  if (!strictPattern.test(imageKey)) {
    throw new Error("Invalid image key or ownership mismatch");
  }
}
