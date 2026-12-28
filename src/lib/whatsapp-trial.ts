// Only local development can use the trial account's inbound message history.
export function trialSender() {
  if (process.env.NODE_ENV !== "development" || process.env.TWILIO_TRIAL_INBOUND !== "true") return null;
  const number = process.env.TWILIO_WHATSAPP_FROM?.trim().replace(/^whatsapp:/, "");
  if (!number || !/^\+[1-9]\d{7,14}$/.test(number)) throw new Error("Invalid trial sender");
  return number;
}

export function verificationText(challenge: string) {
  return "Verify my seller WhatsApp: " + challenge;
}

type TrialMessage = {
  direction: string;
  from: string;
  to: string;
  status: string;
  body: string;
};

export async function receivedChallenge(phone: string, challenge: string) {
  const sender = trialSender();
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const key = process.env.TWILIO_API_KEY_SID?.trim();
  const secret = process.env.TWILIO_API_KEY_SECRET?.trim();
  if (!sender || !sid || !key || !secret) throw new Error("Incomplete WhatsApp trial settings");
  const from = "whatsapp:" + phone;
  const to = "whatsapp:" + sender;
  const url = new URL("https://api.twilio.com/2010-04-01/Accounts/" + sid + "/Messages.json");
  url.search = new URLSearchParams({ From: from, To: to, PageSize: "10" }).toString();
  const res = await fetch(url, {
    headers: { Authorization: "Basic " + Buffer.from(key + ":" + secret).toString("base64") },
    cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error("WhatsApp trial lookup failed: " + res.status);
  const data = await res.json() as { messages: TrialMessage[] };
  return data.messages.some(m => m.direction === "inbound" && m.status === "received"
    && m.from === from && m.to === to && m.body.trim() === verificationText(challenge));
}
