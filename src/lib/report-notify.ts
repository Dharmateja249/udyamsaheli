export interface ReportNotifyInput {
  reportId: string;
  targetType: "STOREFRONT" | "USER";
  targetId: string;
  reason: string;
  reporterId: string;
}

export interface ReportNotifyDeps {
  webhookUrl?: string;
  fetchFn?: typeof fetch;
}

export async function notifyAdminOnReport(
  input: ReportNotifyInput,
  deps?: ReportNotifyDeps
): Promise<void> {
  const fetchFn = deps?.fetchFn ?? fetch;
  const webhookUrl = (deps?.webhookUrl ?? process.env.REPORT_NOTIFY_WEBHOOK_URL)?.trim();

  if (webhookUrl) {
    try {
      const res = await fetchFn(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "report.created",
          reportId: input.reportId,
          targetType: input.targetType,
          targetId: input.targetId,
          reporterId: input.reporterId,
          reasonPreview: input.reason.slice(0, 200),
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) {
        console.warn(`[report-notify] webhook returned status ${res.status}`);
      }
    } catch (err) {
      console.warn(
        "[report-notify] webhook notification failed:",
        err instanceof Error ? err.message : "unknown error"
      );
    }
    return;
  }

  const resendKey = process.env.RESEND_API_KEY?.trim();
  const adminEmail = process.env.ADMIN_ALERT_EMAIL?.trim();
  if (resendKey && adminEmail) {
    try {
      const res = await fetchFn("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendKey}`,
        },
        body: JSON.stringify({
          from: process.env.REPORT_NOTIFY_FROM?.trim() || "alerts@udyamsaheli.in",
          to: [adminEmail],
          subject: `[UdyamSaheli] New ${input.targetType} report (${input.reportId})`,
          text: `Report ${input.reportId} submitted against ${input.targetType} ${input.targetId}.`,
        }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) {
        console.warn(`[report-notify] email returned status ${res.status}`);
      }
    } catch (err) {
      console.warn(
        "[report-notify] email notification failed:",
        err instanceof Error ? err.message : "unknown error"
      );
    }
  }
}
