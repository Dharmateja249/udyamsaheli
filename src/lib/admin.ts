export function parseAdminClerkIds(
  raw: string | undefined = process.env.ADMIN_CLERK_IDS
): Set<string> {
  if (!raw) {
    return new Set();
  }
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
  );
}

export function isAdminClerkId(
  clerkUserId: string | null | undefined,
  rawAdminIds?: string
): boolean {
  if (!clerkUserId) {
    return false;
  }
  const trimmed = clerkUserId.trim();
  if (!trimmed) {
    return false;
  }
  return parseAdminClerkIds(rawAdminIds).has(trimmed);
}
