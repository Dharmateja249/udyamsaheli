import { PrismaClient } from "@prisma/client";
import { createClient } from "@supabase/supabase-js";
import { readdirSync } from "node:fs";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd(), true);
const env = process.env;
const origin = env.E2E_STAGING_ORIGIN;
let failures = 0;

async function check(name, task) {
  try {
    await task();
    console.log("PASS", name);
  } catch (error) {
    // Never print provider response bodies, raw connection URLs or credentials.
    const reason = error.cause?.code || error.errorCode || error.code || error.name;
    console.error("BLOCKED", name, reason);
    failures++;
  }
}

function requireCheck(value, code) {
  if (!value) throw Object.assign(new Error(), { code });
}

async function probe(path, init, status) {
  requireCheck(origin && new URL(origin).origin === origin && origin.startsWith("https://"), "MISSING_STAGING_HTTPS_ORIGIN");
  const response = await fetch(new URL(path, origin), {
    ...init, redirect: "manual", signal: AbortSignal.timeout(8000),
  });
  requireCheck(response.status === status, "HTTP_" + response.status);
  return response;
}

await check("Preview and database health", async () => {
  const health = await (await probe("/api/v1/health", {}, 200)).json();
  requireCheck(health.db === "ok" && health.ok, "HEALTH_FAILED");
});
await check("Scheduler rejects unauthenticated calls", async () => {
  await probe("/api/v1/internal/sweep", { method: "POST" }, 401);
});
await check("Clerk test instance", async () => {
  requireCheck(env.CLERK_SECRET_KEY?.startsWith("sk_test_") &&
    env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_"), "MISSING_TEST_KEYS");
  const response = await fetch("https://api.clerk.com/v1/instance", {
    headers: { Authorization: "Bearer " + env.CLERK_SECRET_KEY },
    redirect: "error", signal: AbortSignal.timeout(8000),
  });
  requireCheck(response.ok, "HTTP_" + response.status);
  await response.body?.cancel();
});
await check("Staging migration history and row security", async () => {
  requireCheck(env.STAGING_DATABASE_URL, "MISSING_STAGING_DATABASE_URL");
  const db = new PrismaClient({ datasourceUrl: env.STAGING_DATABASE_URL });
  try {
    const expected = readdirSync("prisma/migrations").filter(name => /^\d+_/.test(name));
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const migrations = await tx.$queryRaw`
        SELECT migration_name FROM public._prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
      `;
      requireCheck(expected.every(id => migrations.some(row => row.migration_name === id)), "PENDING_MIGRATIONS");
      const tables = await tx.$queryRaw`
        SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname='public'
      `;
      requireCheck(tables.some(row => row.tablename === "payment_events") &&
        tables.every(row => row.rowsecurity), "RLS_INCOMPLETE");
    });
  } finally {
    await db.$disconnect();
  }
});
await check("Staging media and quarantine permissions", async () => {
  requireCheck(env.STAGING_SUPABASE_URL && env.STAGING_SUPABASE_SERVICE_ROLE_KEY, "MISSING_STAGING_STORAGE");
  const client = createClient(env.STAGING_SUPABASE_URL, env.STAGING_SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const publicBucket = await client.storage.getBucket(env.STAGING_SUPABASE_STORAGE_BUCKET || "udyamsaheli-media");
  const privateBucket = await client.storage.getBucket("udyamsaheli-quarantine");
  requireCheck(publicBucket.data?.public === true && privateBucket.data?.public === false, "CHECK_BUCKET_ACCESS");
});
await check("Twilio sender and templates configured locally", async () => {
  requireCheck(env.ADMIN_CLERK_IDS?.trim(), "MISSING_ADMIN_CLERK_IDS");
  requireCheck(env.REPORT_NOTIFY_WEBHOOK_URL?.startsWith("https://") ||
    (env.RESEND_API_KEY?.trim() && env.ADMIN_ALERT_EMAIL?.trim()), "MISSING_REPORT_ALERTS");
  requireCheck(env.SWEEP_SECRET?.trim(), "MISSING_SWEEP_SECRET");
  const hasApiKey = env.TWILIO_API_KEY_SID?.trim() || env.TWILIO_API_KEY_SECRET?.trim();
  if (hasApiKey) {
    requireCheck(/^SK[a-f0-9]{32}$/i.test(env.TWILIO_API_KEY_SID?.trim() ?? "") &&
      env.TWILIO_API_KEY_SECRET?.trim(), "INVALID_TWILIO_API_KEY");
  }
  requireCheck(env.TWILIO_ACCOUNT_SID && (hasApiKey || env.TWILIO_AUTH_TOKEN) && env.TWILIO_WHATSAPP_FROM,
    "MISSING_TWILIO_CREDENTIALS");
  requireCheck(/^HX[a-f0-9]{32}$/i.test(env.TWILIO_VERIFY_CONTENT_SID || ""), "MISSING_VERIFY_CONTENT_SID");
});
await check("Seller Web Push keys configured", async () => {
  requireCheck(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT, "MISSING_VAPID_SETTINGS");
});
await check("Clerk webhook configuration present locally", async () => {
  requireCheck(env.CLERK_WEBHOOK_SECRET?.startsWith("whsec_"), "MISSING_CLERK_WEBHOOK_SECRET");
});
process.exitCode = failures ? 1 : 0;
