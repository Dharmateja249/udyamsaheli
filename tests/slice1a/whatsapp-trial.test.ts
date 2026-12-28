import { afterEach, expect, it, vi } from "vitest";
import { receivedChallenge, trialSender, verificationText } from "@/lib/whatsapp-trial";

const phone = "+919123456789";
const sender = "+15555550111";
const challenge = "a".repeat(32);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("requires a received inbound message with the exact seller, sender and challenge", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("TWILIO_TRIAL_INBOUND", "true");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC" + "a".repeat(32));
  vi.stubEnv("TWILIO_API_KEY_SID", "SK" + "b".repeat(32));
  vi.stubEnv("TWILIO_API_KEY_SECRET", "fixture");
  vi.stubEnv("TWILIO_WHATSAPP_FROM", "whatsapp:" + sender);
  const message = {
    from: "whatsapp:" + phone, to: "whatsapp:" + sender,
    direction: "inbound", status: "received", body: verificationText(challenge),
  };
  const fetchMessages = vi.fn().mockResolvedValueOnce(Response.json({ messages: [
    { ...message, direction: "outbound-api" },
    { ...message, from: "whatsapp:+919999999999" },
    { ...message, to: "whatsapp:+15555550122" },
    { ...message, body: "previous challenge" },
    { ...message, status: "failed" },
  ] })).mockResolvedValueOnce(Response.json({ messages: [message] }));
  vi.stubGlobal("fetch", fetchMessages);
  expect(await receivedChallenge(phone, challenge)).toBe(false);
  expect(await receivedChallenge(phone, challenge)).toBe(true);
  const [url, options] = fetchMessages.mock.calls[0];
  expect(url.searchParams.get("From")).toBe(message.from);
  expect(url.searchParams.get("To")).toBe(message.to);
  expect(options.cache).toBe("no-store");
});

it("keeps the trial flow disabled in production even with the local flag set", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TWILIO_TRIAL_INBOUND", "true");
  expect(trialSender()).toBeNull();
});
