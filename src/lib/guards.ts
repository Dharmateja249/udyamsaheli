const SENSITIVE_PUBLIC_MARKERS = [
  "SERVICE_ROLE",
  "SECRET",
  "AUTH_TOKEN",
  "PRIVATE",
  "PASSWORD",
  "DATABASE_URL",
  "DIRECT_URL",
];

/** Prevents test auth bypasses from ever running outside an explicit NODE_ENV=test environment. */
export function assertAuthBypassSafe(
  env: Record<string, string | undefined> = process.env
): void {
  if (env.NODE_ENV !== "test" && env.ALLOW_TEST_AUTH_BYPASS === "true") {
    throw new Error(
      "Fatal startup guard: ALLOW_TEST_AUTH_BYPASS may only be enabled when NODE_ENV=test"
    );
  }
}

/** Refuses running destructive integration tests unless the URL clearly targets a test database. */
export function assertTestDatabaseUrl(url: string | undefined): void {
  if (!url) {
    throw new Error("TEST_DATABASE_URL is required for database integration tests");
  }
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error("Invalid test database URL");
  }
  const database = target.pathname.slice(1);
  if (target.searchParams.has("schema") && target.searchParams.get("schema") !== "public") {
    throw new Error("Dedicated test database must use its public schema");
  }
  if (!["postgresql:", "postgres:"].includes(target.protocol) ||
      !/(?:^|[_-])test(?:[_-]|$)/i.test(database)) {
    throw new Error(
      "Safety guard: TEST_DATABASE_URL must target a dedicated test database containing 'test' in the URL"
    );
  }
}

export function listPublicEnvLeakViolations(
  env: Record<string, string | undefined> = process.env
): string[] {
  return Object.keys(env).filter((key) => {
    if (!key.startsWith("NEXT_PUBLIC_")) return false;
    return SENSITIVE_PUBLIC_MARKERS.some((marker) => key.includes(marker));
  });
}
