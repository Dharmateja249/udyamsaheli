export function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "development") return;
  const secret = process.env.SWEEP_SECRET?.trim();
  const port = process.env.PORT;
  if (!secret || !port || !/^\d+$/.test(port)) return;

  // Local development has no hosted scheduler. Keep only one request in flight.
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch(`http://localhost:${port}/api/v1/internal/sweep`, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}` },
        redirect: "error",
        signal: AbortSignal.timeout(55000),
      });
      if (!response.ok || response.headers.get("X-Push-Claims") === "-1") {
        console.warn("Local order sweep failed", response.status);
      }
    } catch {
      console.warn("Local order sweep unavailable");
    } finally {
      busy = false;
    }
  }, 60000).unref();
}
