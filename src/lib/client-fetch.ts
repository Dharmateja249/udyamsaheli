export async function safeParseJson<T = Record<string, unknown>>(
  res: Response
): Promise<T | null> {
  const ct = res.headers.get("content-type") || "";
  if (!ct.toLowerCase().includes("application/json")) {
    return null;
  }
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}
