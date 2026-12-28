import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sendTwilioWhatsAppMessage } from "@/lib/whatsapp";

const request = vi.fn();
const sid = "HX" + "a".repeat(32);

beforeEach(() => {
  request.mockClear();
  vi.stubEnv("TWILIO_API_KEY_SID", "");
  vi.stubEnv("TWILIO_API_KEY_SECRET", "");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC" + "a".repeat(32));
  vi.stubEnv("TWILIO_AUTH_TOKEN", "fake_token");
  vi.stubEnv("TWILIO_WHATSAPP_FROM", "+14155238886");
  vi.stubEnv("PUBLIC_BASE_URL", "https://stage.example.com");
  vi.stubGlobal("fetch", request);
  request.mockResolvedValue(new Response(JSON.stringify({ sid: "SM123" })));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("sends a sandbox seller code using API key credentials without an account token", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("TWILIO_ALLOW_SANDBOX_BODY", "true");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "");
  vi.stubEnv("TWILIO_VERIFY_CONTENT_SID", "");
  const key = "SK" + "b".repeat(32);
  vi.stubEnv("TWILIO_API_KEY_SID", key);
  vi.stubEnv("TWILIO_API_KEY_SECRET", "test_secret");
  await sendTwilioWhatsAppMessage({
    toPhoneE164: "+919876543210", body: "Code: 123456",
    template: { kind: "verification", code: "123456" },
  });
  const [url, options] = request.mock.calls[0];
  expect(url).toContain("/Accounts/" + process.env.TWILIO_ACCOUNT_SID + "/Messages.json");
  expect(options.headers.Authorization).toBe("Basic " + Buffer.from(key + ":test_secret").toString("base64"));
  expect(new URLSearchParams(options.body).get("Body")).toBe("Code: 123456");
});

it("rejects an incomplete API key even with an account token", async () => {
  vi.stubEnv("TWILIO_API_KEY_SID", "SK" + "b".repeat(32));
  await expect(sendTwilioWhatsAppMessage({
    toPhoneE164: "+919876543210", body: "private",
  })).rejects.toThrow(/incomplete/i);
  expect(request).not.toHaveBeenCalled();
});

it("maps sandbox verification variables to the app name and code", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("TWILIO_VERIFY_CONTENT_SID", sid);
  vi.stubEnv("TWILIO_VERIFY_SANDBOX_TWO_FIELDS", "true");
  await sendTwilioWhatsAppMessage({
    toPhoneE164: "+919876543210", body: "private",
    template: { kind: "verification", code: "123456" },
  });
  const form = new URLSearchParams(request.mock.calls[0][1].body);
  expect(form.get("ContentSid")).toBe(sid);
  expect(JSON.parse(form.get("ContentVariables")!)).toEqual({ "1": "UdyamSaheli", "2": "123456" });
  expect(form.has("Body")).toBe(false);
});

it("sends a verification template without a free-form body or order callback", async () => {
  vi.stubEnv("TWILIO_VERIFY_CONTENT_SID", sid);
  await sendTwilioWhatsAppMessage({
    toPhoneE164: "+919876543210", body: "private",
    template: { kind: "verification", code: "123456" },
  });
  const form = new URLSearchParams(request.mock.calls[0][1].body);
  expect(form.get("ContentSid")).toBe(sid);
  expect(form.get("ContentVariables")).toBe('{"1":"123456"}');
  expect(form.has("Body")).toBe(false);
  expect(form.has("StatusCallback")).toBe(false);
});

it("refuses a missing order template before sending any customer information", async () => {
  vi.stubEnv("TWILIO_ORDER_CONTENT_SID", "");
  await expect(sendTwilioWhatsAppMessage({
    toPhoneE164: "+919876543210", body: "private",
    template: { kind: "order", orderId: "ord_1", details: {
          orderNumber: 1, customerName: "Asha", customerPhone: "+919876543210",
          items: [{ title: "Laddu", quantity: 2 }], totalPaise: 12550,
          preferredPickupTime: "5 PM", notes: "No\nnuts", dashboardUrl: "/seller/orders/ord_1",
        } },
  })).rejects.toThrow(/template/i);
  expect(request).not.toHaveBeenCalled();
});
