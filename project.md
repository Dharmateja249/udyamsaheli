# UdyamSaheli — Project & Architecture Guide

> **UdyamSaheli** (*"Entrepreneur Friend"*) is a privacy-first, mobile-friendly digital storefront and order-coordination platform built for **homemakers, widowed women, and local women entrepreneurs in India** so they can showcase their products, receive orders via WhatsApp and web notifications, and coordinate local self-pickup and UPI/cash payments without technical expertise or heavy upfront costs.

---

## 1. The Problem & Product Idea

### Why UdyamSaheli Exists
Many homemakers and women entrepreneurs already have strong skills—homemade pickles, snacks, tailoring, embroidery, crafts, baked goods—but rely on informal WhatsApp groups and word-of-mouth. Building a custom website is expensive and technically overwhelming, while large marketplaces charge high commissions, require complex logistics, and expose sellers' personal details publicly.

### Core Design Principles
1. **Shareable Storefront First (`/store/[slug]`):** Instead of an empty marketplace with a cold-start problem, every seller gets a fast, shareable link (`https://<domain>/store/<slug>`) with a WhatsApp-friendly JPEG `og:image` preview card and downloadable QR code for flyers/packaging.
2. **Safety & Privacy for Home-Based Women Sellers:**
   - **Location Toggle (`HOME_BASED` vs `PUBLIC_SHOP`):** A public shop can display its full address on `/store/[slug]`. A home-based seller shows only **Locality + Pincode** publicly; her **landmark, exact address, WhatsApp number, and UPI ID** stay hidden until she explicitly **accepts** an order (and are re-hidden if cancelled).
   - **Phone & Abuse Protection:** Orders require a verified `+91` mobile number, sellers cannot receive orders from blocked customers, and sellers can pause orders anytime (`acceptingOrders`).
3. **Flexible Indian Payment Policies (Zero Platform Commission):**
   - Sellers choose `FULL_ON_PICKUP`, `ADVANCE_PERCENT` (1–99% upfront via UPI, remainder on pickup), or `FULL_UPFRONT`.
   - Money moves directly buyer-to-seller (UPI QR / deep link / cash on pickup); UdyamSaheli never holds or refunds funds and surfaces clear disclaimers.
4. **Accessible Bilingual Seller Studio:**
   - Seller management screens (`/seller/*`) support **English and Hindi (`en` / `hi`)** via a simple cookie-based switcher without altering public storefront URLs.

---

## 2. End-to-End User Flows

### A. Seller Onboarding & Storefront Setup
1. Sign in via Clerk (`/sign-in` / `/sign-up`) → synced to `users` via `/api/v1/webhooks/clerk` (Svix-verified) and `/api/v1/me`.
2. Fill storefront profile at `/seller/profile` (shop name, category, description, `HOME_BASED` vs `PUBLIC_SHOP`, locality/pincode/landmark/full address, payment policy + optional UPI ID).
3. **2-Step WhatsApp Verification:** Seller joins the Twilio WhatsApp Sandbox (`join <word>`) and verifies a 6-digit HMAC-hashed code (`/api/v1/storefronts/me/whatsapp/send` & `verify`) before `acceptingOrders` can be enabled.
4. **Products & Work Gallery:** Seller uploads compressed product photos (`/seller/products`) and work-quality showcase photos (`/seller/gallery`) with a privacy reminder against house numbers/nameplates.
5. *(Optional)* Enable Web Push alerts (`/api/v1/seller/push`) in addition to WhatsApp notifications.

### B. Customer Browse, Cart & Checkout
1. Anyone can browse `/store/[slug]` without logging in (fast cached Server Component).
2. Customers add items from a single store into a `localStorage` cart (`udyamsaheli_cart_v1`), which survives Clerk sign-in redirects and prompts before switching stores.
3. At checkout (`POST /api/v1/orders`), the buyer must be signed in with a verified `+91` number (phone-sharing consent shown), and the backend atomically validates store status, blocklist, stock/made-to-order status, cart drift, rate limits, and idempotency before creating the order and queuing a WhatsApp/push alert.

### C. Order Lifecycle & Progressive Reveal
```
PENDING ──(Seller Accept, before 24h expiresAt)──▶ ACCEPTED ──▶ READY ──▶ COMPLETED
   │                                                  │           │
   ├──(Customer Cancel)──▶ CANCELLED                  └──(Seller)─┴──(Seller)──▶ CANCELLED
   └──(24h Sweep)────────▶ CANCELLED (SYSTEM)
```
- **While `PENDING`:** Seller sees the buyer's verified phone number and receives a WhatsApp/Push alert. Buyer sees "What happens next" + 24h expiry countdown, while `HOME_BASED` full address, landmark, seller WhatsApp, and UPI remain hidden.
- **Once `ACCEPTED` / `READY`:** Buyer unlocks full pickup address, landmark, UPI QR / deep link (if upfront payment applies), and `wa.me` chat with the seller. Seller gets a one-tap **"Message customer on WhatsApp"** button.
- **Once `COMPLETED`:** Distinct completed customer count updates on `/store/[slug]`.

---

## 3. Tech Stack

| Layer | Technology | Why It Is Used |
|---|---|---|
| **Framework** | Next.js `16.5.1` (App Router), React `19.3.1`, TypeScript `5` | Unified full-stack app (SSR/cached storefronts + API Route Handlers), avoiding CORS, cold-sleeping separate backends, and duplicated schemas. |
| **Styling** | Tailwind CSS `4.3.3` | Rapid, mobile-first responsive UI with minimal CSS bundle size for low-bandwidth devices. |
| **Database & ORM** | Supabase PostgreSQL + Prisma `6.19.3` | Managed Postgres with pooled runtime (`?pgbouncer=true`) + direct migrations, typed queries, and SQL `CHECK` constraints + Row Level Security (RLS). |
| **Object Storage** | Supabase Storage (`udyamsaheli-media`) | Durable image storage across deployments, server-verified uploads via `service_role` key, and public CDN URLs. |
| **Image Processing** | Browser compression + `sharp` `0.35.6` | Resizes, auto-rotates (`.rotate()`), strips EXIF/GPS metadata, converts products/gallery to WebP and OG covers to JPEG (`< 300 KB`). |
| **Auth & Webhooks** | Clerk (`@clerk/nextjs` `7.13.0`) + `svix` `2.11.2` | Managed session handling, `+91` phone verification enforcement, and signed `user.*` sync webhooks. |
| **Notifications** | Twilio WhatsApp + `web-push` `4.0.0` | Automated WhatsApp order alerts + delivery status callbacks, plus browser Web Push fallback. |
| **Validation & Phone** | `zod` `4.6.7` + `libphonenumber-js` `1.13.18` | Strict request validation and E.164 Indian `+91[6-9]\d{9}` normalization. |
| **i18n** | `next-intl` `4.17.2` | Cookie/`Accept-Language` Hindi & English translations for the Seller Studio without `[locale]` URL prefixes. |
| **Testing** | Vitest `5.1.2` + Playwright `1.66.1` | Fast offline unit/integration/concurrency suites (`tests/`) + browser E2E (`tests/e2e/`). |

---

## 4. Key Architectural Decisions

1. **Unified Next.js App with `handler.ts` + `route.ts` Separation:**
   Every API route splits pure business logic (`createXHandler(deps)` in `handler.ts`) from Next.js/Prisma/Clerk wiring (`route.ts`). This allows 100% offline, deterministic unit and concurrency testing without a live database or `.env`.
2. **Next.js 16 `cacheComponents: true` & Auth-Free Public Storefronts:**
   - `getCachedPublicStorefront` in `src/lib/public-storefront.ts` uses `"use cache"`, `cacheTag("store-${slug}")`, and `cacheLife("minutes")` with **zero** `auth()`, `cookies()`, or `headers()` calls so `/store/[slug]` stays fast and cacheable for buyers and WhatsApp link crawlers.
   - Seller/customer/admin dynamic pages wrap dynamic reads inside `<Suspense>` with `await connection()` (never `export const dynamic = "force-dynamic"`), and order/admin GET routes return `Cache-Control: private, no-store`.
   - Storefront writes call `revalidateTag` / `updateTag` + `revalidatePath` so inventory, pause status, and completed counts refresh immediately.
3. **Unprefixed `next-intl` Routing:**
   Locale resolution (`udyam_locale` cookie + `Accept-Language` header via `src/i18n/request.ts`) lives inside `src/app/seller/layout.tsx` (`<Suspense>`), leaving `/`, `/store/[slug]`, `/orders/*`, and `/api/*` URLs completely unprefixed.
4. **Money in Integer Paise + Snapshot Integrity:**
   All prices, totals, upfront amounts, and remaining amounts are stored as integer paise (`Int`) with `BIGINT`-safe arithmetic in `calculateOrderSplit` (floor rounding so `upfront + remaining === total`). Orders snapshot `paymentPolicySnapshot`, `advancePercentSnapshot`, and `unitPricePaise` at checkout time.
5. **Reliable Notifications via Outbox + `after()` + 2-Phase Sweep:**
   Order creation writes an `OrderNotification` (`QUEUED`) inside the order DB transaction, dispatches post-response via Next.js `after()` (claiming `QUEUED → SENDING`), and recovers/retries via `/api/v1/internal/sweep` using a 2-phase `SELECT ... FOR UPDATE SKIP LOCKED` claim so external HTTP calls never hold DB locks.

---

## 5. Security, Privacy & Concurrency Hardening

- **Database Row Level Security (RLS):** Every table in `public` (including `_prisma_migrations`) has RLS enabled with `REVOKE ALL` from `anon`/`authenticated`, plus an `ensure_rls_on_public_tables` DDL event trigger (`prisma/sql/supabase_setup.sql`) so future tables cannot accidentally expose Supabase PostgREST data.
- **SQL `CHECK` Constraints:** NULL-safe `CHECK` constraints enforce payment policy percentages (`1..99` iff `ADVANCE_PERCENT`), non-null `upiId` for upfront policies, exact `upfrontPaise + remainingPaise = totalPaise`, and minimum product pricing.
- **Route Protection (`src/proxy.ts`):** Clerk middleware protects `/seller/*`, `/admin/*`, `/orders/*`, `/api/v1/orders*`, `/api/v1/reports*`, `/api/v1/work-photos*`, and `/api/v1/seller/*`, while explicitly allowing public storefronts, health checks, signed webhooks (`/api/v1/webhooks/*`), and secret-protected `/api/v1/internal/sweep`.
- **Strict `toOrderDto` Privacy Matrix (`src/lib/order-dto.ts`):** Tested across every combination of `status × viewerRole × locationVisibility × paymentPolicy`—preventing address/landmark/UPI/WhatsApp leaks on `PENDING` or `CANCELLED` orders and omitting `refundNote` from customer responses.
- **Webhook & Secret Security:**
  - Clerk webhooks verified with `svix` over raw request text.
  - Twilio status callbacks verified fail-closed via `X-Twilio-Signature` HMAC-SHA1 over `PUBLIC_BASE_URL`, with forward-only status rank (`QUEUED < SENDING/FAILED < SENT < DELIVERED`).
  - Internal sweep secret verified via constant-time comparison (`crypto.timingSafeEqual`).
  - `ADMIN_CLERK_IDS` parsed as an exact trimmed `Set<string>` (`src/lib/admin.ts`) to prevent substring spoofing.
- **Concurrency & Abuse Controls:**
  - `pg_advisory_xact_lock` serializes per-customer-per-store pending order checks (`MAX_PENDING_ORDERS_PER_CUSTOMER_PER_STORE = 3`).
  - Atomic `storefronts.orderCounter` increment + `(customerId, idempotencyKey)` unique constraint (`P2002` replay vs `409` payload-hash mismatch) prevents duplicate orders on double-taps.
  - Atomic CAS `updateMany` (`status = 'PENDING' AND expiresAt > NOW()`) resolves accept vs cancel vs expiry races deterministically (`409 Conflict` vs `410 Gone`).
  - Rate limits persisted in `rate_limits` (`MAX_ORDERS_PER_USER_PER_HOUR = 10`, `MAX_ORDERS_PER_STORE_PER_HOUR = 60`, upload & WhatsApp code send caps).

---

## 6. Database Schema & Migrations

Defined in `prisma/schema.prisma` with 4 migrations under `prisma/migrations/`:
- `20261211000000_init` — Core tables (`users`, `storefronts`, `products`, `work_photos`, `orders`, `order_items`, `order_notifications`, `blocked_customers`, `reports`, `rate_limits`), enums, indexes, RLS, and NULL-safe `CHECK` constraints.
- `20261223000000_order_safety` — Order safety constraint/index refinements.
- `20261227000000_seller_verification` — Seller verification refinements.
- `20261228000000_seller_push` — Web Push subscription storage for seller notifications.
- `prisma/sql/supabase_setup.sql` — Auto-RLS DDL event trigger (`rls_auto_enable`), `_prisma_migrations` RLS, and `udyamsaheli-media` Storage bucket setup.

---

## 7. Codebase Map

- **`src/app/` (Pages & API Routes)**
  - Public: `/` (`page.tsx`), `/store/[slug]` (`page.tsx`, `error.tsx`), `/sign-in`, `/sign-up`, `/terms`, `/privacy`
  - Customer: `/orders`, `/orders/[id]`
  - Seller Studio: `/seller` (`layout.tsx`, `page.tsx`), `/seller/profile`, `/seller/products`, `/seller/gallery`, `/seller/orders`, `/seller/orders/[id]`
  - Admin: `/admin/reports`
  - API v1 (`src/app/api/v1/`): `health`, `me`, `storefronts/me`, `storefronts/me/whatsapp/{send,verify}`, `uploads/image`, `products`, `products/[id]`, `work-photos`, `work-photos/[id]`, `reports`, `admin/reports`, `admin/reports/[id]`, `orders`, `orders/[id]`, `orders/[id]/{accept,ready,complete,cancel,mark-paid}`, `seller/blocked-customers`, `seller/blocked-customers/[id]`, `seller/push`, `webhooks/clerk`, `webhooks/twilio-status`, `internal/sweep`
- **`src/lib/` (Core Domain & Infrastructure)**
  - `domain.ts`, `shared-domain.ts`: Caps, phone normalization, slug generation, UPI URI builder, WhatsApp URL builder, paise split math, status transitions, HMAC/hashing helpers.
  - `orders-service.ts`, `order-dto.ts`: Transactional checkout, CAS lifecycle transitions, outbox/sweep, and privacy DTO projection.
  - `public-storefront.ts`: Cached public storefront reader & forbidden-key-safe DTO.
  - `media.ts`, `storage.ts`, `client-image.ts`: Magic-byte checks, Sharp pipeline, Supabase Storage upload/cleanup, client WebP/JPEG compression.
  - `whatsapp.ts`, `whatsapp-trial.ts`, `order-push.ts`, `report-notify.ts`: Twilio WhatsApp messaging/alerts, Web Push notifications, best-effort admin report alerts.
  - `auth.ts`, `admin.ts`, `guards.ts`, `http.ts`, `prisma.ts`, `rate-limit.ts`, `gallery-moderation.ts`, `client-fetch.ts`: Auth/user upsert, admin allowlist, prod safety guards, error mapping, atomic DB rate limits.
- **`src/components/` & `src/i18n/` & `messages/`**
  - Storefront & Cart: `StoreShareTools.tsx`, `StoreReportButton.tsx`, `cart/{CartProvider,AddToCartButton,StoreCartDrawer}.tsx`
  - Orders: `orders/{CustomerOrdersListClient,CustomerOrderClient}.tsx`, `seller/{SellerOrdersClient,SellerOrderClient,SellerAlertBanner}.tsx`
  - Seller & Admin: `SellerProfileClient.tsx`, `SellerProductsClient.tsx`, `SellerGalleryClient.tsx`, `SellerLanguageSwitcher.tsx`, `AdminReportsClient.tsx`, `AccountMenu.tsx`, `RoleAuth.tsx`
  - Localization: `src/i18n/{locale,request}.ts`, `messages/{en,hi}.json`
- **`docs/`**
  - `docs/cron-setup.md` — Sweep cron configuration (`pg_cron`, Vercel Cron, GitHub Actions caveats).
  - `docs/phase-1-rollout.md` — Rollout and operational guidance.

---

## 8. Testing & Verification Suites

Vitest (`vitest.config.mts`, excluding `tests/e2e/**`) runs offline suites without `.env`, while Playwright (`playwright.config.ts`) owns browser E2E specs:
- **`tests/step0/`** (`npm run test:step0`): Domain math, guards, health, migration SQL audit, plus live DB constraint/RLS (`db-constraints-and-rls.test.ts`) and Supabase Storage (`storage-security.test.ts`) tests.
- **`tests/slice1a/`** (`npm run test:slice1a`): Clerk webhook, storefront profile, WhatsApp verification & trial, image pipeline/products, public DTO privacy.
- **`tests/slice1b/`** (`npm run test:slice1b`): Admin allowlist, work photos (`purpose="gallery"`, 20-cap, `.remove()` reference check), reports/moderation (`409`, cache invalidation), EN/HI dictionary parity & DTO scans.
- **`tests/slice2a/`** (`npm run test:slice2a`): Checkout validation, 20-parallel concurrency & quota boundaries, full `status × role × visibility × policy` DTO matrix, blocked customers, Twilio HMAC webhook & forward-only rank, 2-phase sweep, Web Push, approved WhatsApp & payment adapter tests.
- **`tests/extreme/`** (`npm run test:extreme`): Static security/RLS audits, concurrency races, infrastructure failure handling, Unicode/zero-width input boundaries.
- **`tests/e2e/`** (`npm run test:e2e`): `pilot-golden-path.spec.ts` and `phase1-smoke.spec.ts`.

---

## 9. Common Commands & Roadmap

### Local Commands
```bash
npm run dev              # Start Next.js dev server
npm run lint             # ESLint check
npx tsc --noEmit         # TypeScript check
npm run build            # Production build
npm test                 # Run all Vitest suites
npm run test:e2e         # Run Playwright E2E specs
npm run db:migrate:deploy # Apply Prisma migrations
```

### Post-Pilot Roadmap (Deferred by Design)
1. **Slice 2b:** Production Meta WhatsApp Business Cloud API + `ACCEPT #0004` reply-to-accept webhook.
2. **Slice 2c:** Custom Bulk Orders (`QUOTED` status, nullable quote pricing, `quoteExpiresAt`).
3. **Phase 2+ Discovery & Community:** Cross-store `/stores` & `/products` catalog browse pages and a private sellers-only Community tab.
