"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

export function StoreShareTools({
  storeName,
  slug,
}: {
  storeName: string;
  slug: string;
}) {
  const [shareUrl, setShareUrl] = useState(`/store/${slug}`);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const fullUrl = `${window.location.origin}/store/${slug}`;
    QRCode.toDataURL(fullUrl, { width: 240, margin: 2 })
      .then((dataUrl) => {
        if (!active) return;
        setShareUrl(fullUrl);
        setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!active) return;
        setShareUrl(fullUrl);
        setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const whatsappShareHref = `https://wa.me/?text=${encodeURIComponent(
    `Check out ${storeName} on UdyamSaheli: ${shareUrl}`
  )}`;

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard permission errors in headless browsers
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <a
        href={whatsappShareHref}
        target="_blank"
        rel="noopener noreferrer"
        className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
      >
        Share Shop on WhatsApp
      </a>
      <button
        type="button"
        onClick={handleCopy}
        className="rounded-lg border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
      >
        {copied ? "Link Copied!" : "Copy Shop Link"}
      </button>
      {qrDataUrl && (
        <a
          href={qrDataUrl}
          download={`${slug}-qr.png`}
          className="rounded-lg border border-orange-200 bg-orange-50 px-3.5 py-2 text-xs font-semibold text-orange-800 hover:bg-orange-100"
        >
          Download QR Code
        </a>
      )}
    </div>
  );
}
