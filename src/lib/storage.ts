import { createClient } from "@supabase/supabase-js";

function getStorageConfig() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || "udyamsaheli-media";
  if (!url || !serviceKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured");
  }
  return { url, serviceKey, bucket };
}

export async function uploadToSupabaseStorage(params: {
  key: string;
  buffer: Buffer;
  contentType: string;
  cacheControl: string;
}): Promise<void> {
  const { url, serviceKey, bucket } = getStorageConfig();
  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false },
  });

  const { error } = await supabase.storage
    .from(bucket)
    .upload(params.key, params.buffer, {
      contentType: params.contentType,
      cacheControl: params.cacheControl,
      upsert: false,
    });

  if (error) {
    throw new Error(`Storage upload failed: ${error.message}`);
  }
}

/** Verifies object existence directly via HTTP HEAD against the public bucket URL (avoids .list truncation). */
export async function storageObjectExists(key: string): Promise<boolean> {
  const { url, bucket } = getStorageConfig();
  const cleanBase = url.replace(/\/+$/, "");
  const cleanKey = key.replace(/^\/+/, "");
  const targetUrl = `${cleanBase}/storage/v1/object/public/${bucket}/${cleanKey}`;

  const res = await fetch(targetUrl, {
    method: "HEAD",
    signal: AbortSignal.timeout(5_000),
  });
  return res.ok;
}

export async function removeFromSupabaseStorage(key: string): Promise<void> {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return;
  }
  const { url, serviceKey, bucket } = getStorageConfig();
  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false },
  });
  const { error } = await supabase.storage.from(bucket).remove([key]);
  if (error) {
    throw new Error(`Storage removal failed: ${error.message}`);
  }
}

export async function removeGalleryMedia(key: string) {
  if (!key.startsWith("sellers/") || !key.includes("/gallery/") || key.includes("..")) {
    throw new Error("Unexpected gallery key");
  }
  const { url, serviceKey, bucket } = getStorageConfig();
  const storage = createClient(url, serviceKey, { auth: { persistSession: false } }).storage;
  for (const name of [bucket, "udyamsaheli-quarantine"]) {
    const { error } = await storage.from(name).remove([key]);
    if (error) throw new Error("Gallery removal failed");
  }
}

export async function syncGalleryObject(key: string, hidden: boolean): Promise<void> {
  if (!key.startsWith("sellers/") || !key.includes("/gallery/") || key.includes("..")) {
    throw new Error("Unexpected gallery key");
  }
  const { url, serviceKey, bucket } = getStorageConfig();
  const quarantine = "udyamsaheli-quarantine";
  if (bucket === quarantine) throw new Error("Invalid public media bucket");
  const storage = createClient(url, serviceKey, {
    auth: { persistSession: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(4000) }) },
  }).storage;
  const source = hidden ? bucket : quarantine;
  const destination = hidden ? quarantine : bucket;
  const { error } = await storage.from(source).move(key, key, { destinationBucket: destination });
  if (error) {
    // A previous run may have moved the object before its DB commit failed.
    const target = await storage.from(destination).exists(key);
    const original = await storage.from(source).exists(key);
    if (!target.data || original.error || original.data) throw new Error("Gallery move failed");
  }
}

export function getPublicMediaUrl(key: string | null | undefined): string | null {
  if (!key) return null;
  const base = process.env.NEXT_PUBLIC_STORAGE_PUBLIC_BASE_URL;
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/${key.replace(/^\/+/, "")}`;
}
