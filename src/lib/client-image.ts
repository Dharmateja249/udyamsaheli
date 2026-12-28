"use client";

export async function compressImageForUpload(
  file: File,
  purpose: "cover" | "product" | "gallery"
): Promise<File> {
  const targetType = purpose === "cover" ? "image/jpeg" : "image/webp";
  const ext = purpose === "cover" ? "jpg" : "webp";

  const bitmap = await createImageBitmap(file);
  const maxDim = 1200;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Canvas 2D context unavailable");
  }
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, targetType, purpose === "cover" ? 0.82 : 0.8)
  );
  if (!blob) {
    throw new Error("Could not compress image in browser");
  }

  return new File([blob], `upload.${ext}`, { type: targetType });
}
