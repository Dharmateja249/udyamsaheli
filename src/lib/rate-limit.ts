import { prisma } from "@/lib/prisma";

/**
 * Atomically consumes one quota slot in PostgreSQL `rate_limits` using a single
 * `INSERT ... ON CONFLICT DO UPDATE` statement (immune to first-window upsert races).
 */
export async function consumeAtomicRateLimit(params: {
  key: string;
  limit: number;
  windowSeconds: number;
}): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ count: number }>>`
    INSERT INTO "rate_limits" ("key", "count", "windowStart", "updatedAt")
    VALUES (${params.key}, 1, NOW(), NOW())
    ON CONFLICT ("key") DO UPDATE
    SET
      "count" = CASE
        WHEN "rate_limits"."windowStart" <= NOW() - (${params.windowSeconds} * INTERVAL '1 second')
          THEN 1
        ELSE "rate_limits"."count" + 1
      END,
      "windowStart" = CASE
        WHEN "rate_limits"."windowStart" <= NOW() - (${params.windowSeconds} * INTERVAL '1 second')
          THEN NOW()
        ELSE "rate_limits"."windowStart"
      END,
      "updatedAt" = NOW()
    WHERE "rate_limits"."windowStart" <= NOW() - (${params.windowSeconds} * INTERVAL '1 second')
       OR "rate_limits"."count" < ${params.limit}
    RETURNING "count";
  `;

  return rows.length > 0;
}
