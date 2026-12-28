export const PERMANENT_TWILIO_ERROR_CODES = new Set([
  21654, // Trial requires a Content SID
  63016, // Outside 24h WhatsApp session window
  63015, // Sandbox recipient has not joined
  21211, // Invalid 'To' phone number
  21617, // Message body exceeds 1600 character limit
]);

export class TwilioDeliveryError extends Error {
  readonly code: number | null;
  readonly isPermanent: boolean;

  constructor(message: string, code: number | null) {
    super(message);
    this.name = "TwilioDeliveryError";
    this.code = code;
    this.isPermanent = code !== null && PERMANENT_TWILIO_ERROR_CODES.has(code);
  }
}

type WhatsAppContent =
  | { kind: "verification"; code: string }
  | { kind: "order"; orderId: string; details: SellerOrderAlertInput };

export async function sendOrderWhatsAppMessage(
  // Retained for historical notification handlers. Never fall back to a WhatsApp sender.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _params: Parameters<typeof sendTwilioWhatsAppMessage>[0]
): Promise<{ providerMessageId: string | null }> {
  throw new Error("WhatsApp order alerts are disabled");
}

export async function sendTwilioWhatsAppMessage(params: {
  template?: WhatsAppContent;
  toPhoneE164: string;
  body: string;
}): Promise<{ providerMessageId: string | null }> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const keySid = process.env.TWILIO_API_KEY_SID?.trim();
  const keySecret = process.env.TWILIO_API_KEY_SECRET?.trim();
  const from = process.env.TWILIO_WHATSAPP_FROM?.trim();

  const sandbox = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const useApiKey = Boolean(keySid || keySecret);
  const username = useApiKey ? keySid : sid;
  const password = useApiKey ? keySecret : process.env.TWILIO_AUTH_TOKEN?.trim();
  if (!sid || !from || !username || !password) {
    if (useApiKey) throw new Error("Incomplete Twilio WhatsApp API key configuration");
    if (!sandbox || process.env.TWILIO_ALLOW_SANDBOX_BODY === "true") {
      throw new Error("Twilio WhatsApp credentials are missing");
    }
    const masked = params.toPhoneE164.replace(/\d(?=\d{4})/g, "*");
    console.info(`[WhatsApp Dev Adapter] Dispatched message to ${masked}`);
    return { providerMessageId: `dev_${Date.now()}` };
  }

  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`;
  const authHeader = Buffer.from(`${username}:${password}`).toString("base64");
  const form = new URLSearchParams({
    From: from.startsWith("whatsapp:") ? from : `whatsapp:${from}`,
    To: `whatsapp:${params.toPhoneE164}`,
  });
  const template = params.template;
  const contentSid = template?.kind === "verification"
    ? process.env.TWILIO_VERIFY_CONTENT_SID
    : template?.kind === "order" ? process.env.TWILIO_ORDER_CONTENT_SID : undefined;

  if (template && contentSid) {
    if (!/^HX[a-f0-9]{32}$/i.test(contentSid)) throw new Error("Invalid WhatsApp content SID");
    form.set("ContentSid", contentSid);
    const variables = template.kind === "verification"
      ? sandbox && process.env.TWILIO_VERIFY_SANDBOX_TWO_FIELDS === "true"
        ? { "1": "UdyamSaheli", "2": template.code }
        : { "1": template.code }
      : sellerOrderVariables(template.details, template.orderId);
    form.set("ContentVariables", JSON.stringify(variables));
  } else {
    if (!sandbox || process.env.TWILIO_ALLOW_SANDBOX_BODY !== "true") {
      throw new Error("Approved WhatsApp content template required");
    }
    form.set("Body", params.body);
  }

  const publicBase = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  if (!sandbox && template?.kind === "order" &&
      (!publicBase?.startsWith("https://") || new URL(publicBase).origin !== publicBase)) {
    throw new Error("HTTPS PUBLIC_BASE_URL required for WhatsApp callbacks");
  }
  if (template?.kind !== "verification" && publicBase?.startsWith("https://")) {
    form.set(
      "StatusCallback",
      `${publicBase.replace(/\/+$/, "")}/api/v1/webhooks/twilio-status`
    );
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Basic ${authHeader}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    let twilioCode: number | null = null;
    try {
      const parsedErr = JSON.parse(errText) as { code?: number };
      if (typeof parsedErr.code === "number") {
        twilioCode = parsedErr.code;
      }
    } catch {
      // non-JSON Twilio error
    }
    throw new TwilioDeliveryError(
      `Twilio API error (${res.status}): ${twilioCode ?? "unknown"}`,
      twilioCode
    );
  }

  const json = (await res.json()) as { sid?: string };
  if (!json.sid) throw new Error("Twilio did not return a message ID");
  return { providerMessageId: json.sid };
}

export const WHATSAPP_ALERT_MAX_LENGTH = 1400;
export const WHATSAPP_ALERT_MAX_ITEMS = 5;

export interface SellerOrderAlertItem {
  title: string;
  quantity: number;
}

export interface SellerOrderAlertInput {
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  totalPaise: number;
  items: SellerOrderAlertItem[];
  preferredPickupTime?: string | null;
  notes?: string | null;
  dashboardUrl: string;
}

function stripAlertInvisibleUnicode(value: string): string {
  return value.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "");
}

function sanitizeAlertSingleLine(raw: string, fallback = ""): string {
  const cleaned = stripAlertInvisibleUnicode(raw).replace(/\s+/g, " ").trim();
  return cleaned || fallback;
}

function sliceSurrogateSafe(value: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0) return "";
  if (value.length <= maxCodeUnits) return value;
  let end = maxCodeUnits;
  const lastCode = value.charCodeAt(end - 1);
  const nextCode = value.charCodeAt(end);
  if (
    lastCode >= 0xd800 &&
    lastCode <= 0xdbff &&
    nextCode >= 0xdc00 &&
    nextCode <= 0xdfff
  ) {
    end -= 1;
  }
  return value.slice(0, end);
}

function truncateAlertText(value: string, maxLen: number): string {
  if (maxLen <= 0) return "";
  if (value.length <= maxLen) return value;
  if (maxLen <= 3) return sliceSurrogateSafe(value, maxLen);
  return `${sliceSurrogateSafe(value, maxLen - 3).trimEnd()}...`;
}

// The approved order template has seven body fields and a dynamic order link.
function sellerOrderVariables(input: SellerOrderAlertInput, orderId: string) {
  const field = (value: string | null | undefined, limit: number, fallback: string) =>
    truncateAlertText(sanitizeAlertSingleLine(value ?? "", fallback), limit);
  const items = input.items.slice(0, WHATSAPP_ALERT_MAX_ITEMS)
    .map(item => field(item.title, 70, "Item") + " × " + item.quantity);
  const remaining = input.items.length - items.length;
  if (remaining > 0) items.push("+" + remaining + " more (see order)");
  return {
    "1": formatAlertOrderNumber(input.orderNumber),
    "2": field(input.customerName, 60, "Customer"),
    "3": field(input.customerPhone, 30, "See order"),
    "4": items.join("; ") || "See order",
    "5": formatAlertRupees(input.totalPaise),
    "6": field(input.preferredPickupTime, 80, "To be arranged"),
    "7": field(input.notes, 180, "None"),
    "8": orderId,
  };
}

function formatAlertOrderNumber(orderNumber: number): string {
  const safeNum = Number.isFinite(orderNumber)
    ? Math.max(0, Math.trunc(orderNumber))
    : 0;
  return `#${String(safeNum).padStart(4, "0")}`;
}

function formatAlertRupees(totalPaise: number): string {
  const safePaise =
    Number.isInteger(totalPaise) && totalPaise >= 0
      ? totalPaise
      : Math.max(0, Math.trunc(Number.isFinite(totalPaise) ? totalPaise : 0));
  const rupees = Math.floor(safePaise / 100);
  const remPaise = String(safePaise % 100).padStart(2, "0");
  return `${rupees}.${remPaise}`;
}

/**
 * Formats a WhatsApp seller order alert, capping displayed items at 5 (`> 5` summary)
 * and guaranteeing total length `<= 1400` characters (`D4-07`).
 */
export function buildSellerOrderAlertMessage(input: SellerOrderAlertInput): string {
  let safeName = truncateAlertText(
    sanitizeAlertSingleLine(input.customerName, "Customer"),
    60
  );
  const safePhone = truncateAlertText(
    sanitizeAlertSingleLine(input.customerPhone, ""),
    30
  );
  let safeDashboardUrl = stripAlertInvisibleUnicode(input.dashboardUrl)
    .replace(/\s+/g, "")
    .trim();
  const pickup = truncateAlertText(sanitizeAlertSingleLine(input.preferredPickupTime ?? ""), 80);
  const safeNotes = input.notes ? sanitizeAlertSingleLine(input.notes) : "";

  const cleanItems = input.items.map((item) => ({
    title: sanitizeAlertSingleLine(item.title, "Item"),
    quantity: Number.isFinite(item.quantity)
      ? Math.max(1, Math.trunc(item.quantity))
      : 1,
  }));

  const visibleItems = cleanItems.slice(0, WHATSAPP_ALERT_MAX_ITEMS);
  const moreCount = cleanItems.length - visibleItems.length;
  const moreLine =
    moreCount > 0 ? `... +${moreCount} more items (see dashboard)` : null;

  const orderLabel = formatAlertOrderNumber(input.orderNumber);
  const totalLine = `Total: ₹${formatAlertRupees(input.totalPaise)}`;

  const assembleCoreLines = (titleCap: number, name: string, url: string) => {
    const headerLine = safePhone
      ? `New Order ${orderLabel} from ${name} (pickup: ${safePhone})`
      : `New Order ${orderLabel} from ${name}`;
    const itemLines = visibleItems.map(
      (item) => `- ${truncateAlertText(item.title, titleCap)} x${item.quantity}`
    );
    const manageLine = `Manage: ${url}`;
    return {
      preManage: [
        headerLine,
        totalLine,
        ...itemLines,
        ...(pickup ? [`Pickup: ${pickup}`] : []),
        ...(moreLine ? [moreLine] : []),
      ],
      manageLine,
    };
  };

  let titleCap = 80;
  let core = assembleCoreLines(titleCap, safeName, safeDashboardUrl);
  let baseBody = [...core.preManage, core.manageLine].join("\n");

  for (const cap of [40, 20]) {
    if (baseBody.length <= WHATSAPP_ALERT_MAX_LENGTH) break;
    titleCap = cap;
    core = assembleCoreLines(titleCap, safeName, safeDashboardUrl);
    baseBody = [...core.preManage, core.manageLine].join("\n");
  }

  if (baseBody.length > WHATSAPP_ALERT_MAX_LENGTH) {
    safeName = truncateAlertText(safeName, 25);
    core = assembleCoreLines(titleCap, safeName, safeDashboardUrl);
    baseBody = [...core.preManage, core.manageLine].join("\n");
  }

  if (baseBody.length > WHATSAPP_ALERT_MAX_LENGTH) {
    const excess = baseBody.length - WHATSAPP_ALERT_MAX_LENGTH;
    const targetUrlLen = Math.max(20, safeDashboardUrl.length - excess);
    safeDashboardUrl = truncateAlertText(safeDashboardUrl, targetUrlLen);
    core = assembleCoreLines(titleCap, safeName, safeDashboardUrl);
    baseBody = [...core.preManage, core.manageLine].join("\n");
  }

  let lines = [...core.preManage, core.manageLine];
  if (safeNotes.length > 0) {
    const remaining = WHATSAPP_ALERT_MAX_LENGTH - baseBody.length - 1;
    if (remaining >= 15) {
      const notePrefix = "Notes: ";
      const maxNoteChars = remaining - notePrefix.length;
      const noteLine = `${notePrefix}${truncateAlertText(safeNotes, maxNoteChars)}`;
      lines = [...core.preManage, noteLine, core.manageLine];
    }
  }

  const message = lines.join("\n");
  if (message.length > WHATSAPP_ALERT_MAX_LENGTH) {
    return truncateAlertText(message, WHATSAPP_ALERT_MAX_LENGTH);
  }
  return message;
}
