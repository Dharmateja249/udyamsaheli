"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";

type AlertState = "loading" | "unsupported" | "blocked" | "off" | "on" | "tab" | "error";
const api = "/api/v1/seller/push";

async function getSettings() {
  const response = await fetch(api, { cache: "no-store" });
  if (!response.ok) throw new Error("Push setup unavailable");
  return response.json() as Promise<{ publicKey: string; devices: string[] }>;
}

async function updateDevice(method: "PUT" | "DELETE", sub: PushSubscription, locale: string) {
  const res = await fetch(api, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...sub.toJSON(), locale }),
  });
  if (!res.ok) throw new Error("Could not update device");
}

export function SellerAlertBanner() {
  const t = useTranslations("common.alertBanner");
  const locale = useLocale();
  const [state, setState] = useState<AlertState>("loading");
  const [busy, setBusy] = useState(false);
  const [localOnly, setLocalOnly] = useState(false);
  const [failed, setFailed] = useState(false);

  const tabOnly = state === "tab";
  useEffect(() => {
    let active = true;
    async function check(): Promise<AlertState> {
      if (!window.isSecureContext || !("serviceWorker" in navigator) ||
          !("Notification" in window) || !("PushManager" in window)) return "unsupported";
      if (Notification.permission === "denied") return "blocked";
      const reg = await navigator.serviceWorker.getRegistration("/seller/");
      const sub = await reg?.pushManager.getSubscription();
      const settings = await getSettings();
      const key = sub?.toJSON().keys?.p256dh;
      return key && settings.devices.includes(key) ? "on" : "off";
    }
    function refresh() {
      if (tabOnly || busy) return;
      check().then(result => { if (active) setState(result); })
        .catch(() => { if (active) setState("error"); });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
  }, [tabOnly, busy]);

  // If the browser allows notifications but has no push connection, watch just this tab.
  useEffect(() => {
    if (state !== "tab") return;
    let active = true;
    let cursor: number | "now" = "now";
    let shop: string | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const res = await fetch(api + "?after=" + cursor + "&locale=" + locale, { cache: "no-store" });
        if (!active) return;
        if (res.status === 401 || res.status === 403 || res.redirected || Notification.permission !== "granted") {
          setState("off");
          return;
        }
        if (!res.ok) throw new Error("Could not load alerts");
        const data = await res.json();
        if (!active) return;
        if (shop && shop !== data.shop) {
          setState("off");
          return;
        }
        shop = data.shop;
        const reg = await navigator.serviceWorker.ready;
        for (const alert of data.alerts) {
          if (!active) return;
          await reg.showNotification(alert.title, {
            body: alert.body, tag: "order-" + alert.orderId, data: { orderId: alert.orderId },
          });
        }
        cursor = data.cursor;
        if (active) setFailed(false);
      } catch {
        if (active) setFailed(true);
      }
      if (active) timer = setTimeout(poll, 20000);
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [state, locale]);

  async function toggle() {
    setBusy(true);
    setFailed(false);
    try {
      if (state === "tab") {
        setState("off");
        return;
      }
      if (state === "on") {
        const reg = await navigator.serviceWorker.getRegistration("/seller/");
        const sub = await reg?.pushManager.getSubscription();
        if (sub) {
          await updateDevice("DELETE", sub, locale);
          await sub.unsubscribe();
        }
        setState("off");
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      await navigator.serviceWorker.register("/seller/order-alerts.js", { scope: "/seller/" });
      const reg = await navigator.serviceWorker.ready;
      setLocalOnly(true);
      const { publicKey } = await getSettings();
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: publicKey,
      });
      await updateDevice("PUT", sub, locale);
      setLocalOnly(false);
      setState("on");
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") return null;
  const enabled = state === "on" || state === "tab";
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-orange-200 bg-orange-50 p-4 text-stone-900">
      <div className="min-w-0 flex-1 basis-56" aria-live="polite">
        <h2 className="text-sm font-bold">{t("title")}</h2>
        <p className="mt-1 text-xs leading-relaxed">{t(state)}</p>
        {failed && localOnly && !enabled && (
          <button type="button" className="mt-2 text-sm font-bold text-orange-900 underline"
            onClick={() => { setFailed(false); setState("tab"); }}>
            {t("useTab")}
          </button>
        )}
        {failed && <p role="alert" className="mt-1 text-sm text-red-800">{t("error")}</p>}
      </div>
      {(enabled || state === "off" || state === "error") && (
        <button type="button" disabled={busy} onClick={toggle}
          className="rounded-xl bg-orange-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-900 disabled:opacity-60">
          {busy ? t("busy") : enabled ? t("disable") : t("enable")}
        </button>
      )}
    </section>
  );
}
