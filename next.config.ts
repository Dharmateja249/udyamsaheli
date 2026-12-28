import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const clerkDomain = process.env.NEXT_PUBLIC_CLERK_DOMAIN
  ? `https://${process.env.NEXT_PUBLIC_CLERK_DOMAIN.replace(/^https?:\/\//, "")}`
  : "";

// Clerk uses its protection service for fraud checks and Turnstile for challenges.
const clerkProtect = "https://*.protect.clerk.com";
const turnstile = "https://challenges.cloudflare.com";

const scriptSrc = [
  "'self'",
  "'unsafe-inline'",
  "'unsafe-eval'",
  "https://*.clerk.accounts.dev",
  clerkProtect,
  turnstile,
  clerkDomain,
]
  .filter(Boolean)
  .join(" ");

const connectSrc = [
  "'self'",
  "https://*.supabase.co",
  "https://*.clerk.accounts.dev",
  "https://api.clerk.com",
  // Clerk Protect probes multiple HTTPS ports during verification.
  `${clerkProtect}:*`,
  clerkDomain,
]
  .filter(Boolean)
  .join(" ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=31536000; includeSubDomains",
  },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      `script-src ${scriptSrc}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://*.supabase.co https://img.clerk.com",
      "font-src 'self' data:",
      `connect-src ${connectSrc}`,
      "worker-src 'self' blob:",
      `frame-src 'self' ${turnstile} ${clerkProtect}`,
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  // Next 16's dev shell validator fails on blocking social preview requests.
  cacheComponents: process.env.NODE_ENV !== "development",
  partialPrefetching: process.env.NODE_ENV !== "development",
  turbopack: {
    resolveAlias: process.env.NODE_ENV === "development"
      ? { "@/lib/public-storefront": "./src/lib/public-storefront.dev.ts" }
      : {},
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

export default withNextIntl(nextConfig);
