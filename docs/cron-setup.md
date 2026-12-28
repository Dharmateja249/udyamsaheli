# UdyamSaheli Internal Sweep — Cron Setup Guidance

> **Phase 2 Scope Note:** This document provides operational setup guidance for Phase 3 deployment. Per Phase 2 requirements, **`.github/workflows/*.yml` and `vercel.json` are intentionally NOT committed** in the repository.

---

## 1. Endpoint Contract

- **Method & Path:** `POST ${PUBLIC_BASE_URL}/api/v1/internal/sweep`
- **Schedule:** Every minute (`* * * * *`). Local development runs this automatically with SWEEP_SECRET set. Use an external scheduler on the deployed site. Monitor X-Push-Claims (-1 indicates failure).
- **Required Header:** `Authorization: Bearer <SWEEP_SECRET>`
- **Auth & Failure Behavior:**
  - Verified with constant-time SHA-256 comparison (`verifyConstantTimeSecret`).
  - **Fail-closed:** Returns `503` if `SWEEP_SECRET` is missing/empty in environment configuration.
  - Returns `401` if the `Authorization` header is missing, malformed, or does not match `SWEEP_SECRET`.
- **Response (`200 OK`):**
  ```json
  {
    "expiredOrdersCount": 0,
    "claimedNotificationsCount": 0,
    "sentCount": 0,
    "failedCount": 0
  }
  ```
- **What Each 1-Minute Run Executes:**
  1. **Phase A (24-hour Pending Order Expiry):** Transitions `PENDING` orders past `expiresAt` to `CANCELLED` with `cancelledBy = 'SYSTEM'` and `cancelReason = 'Order expired after 24 hours without seller response'`.
  2. Legacy WhatsApp notifications are no longer claimed or retried. Seller Web Push runs after checkout commits and retries failed devices after 1, 2, 4 and 8 minutes.

---

## 2. Option 1 (Recommended): Supabase `pg_cron` + `pg_net` with Supabase Vault

Using Supabase's built-in `pg_cron` and `pg_net` extensions keeps scheduling inside your database cluster with zero external CI drift and no `GET`/`POST` mismatch.

### Step 1: Enable Extensions (Supabase SQL Editor)

```sql
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
```

### Step 2: Store Secrets in Supabase Vault

Never hardcode `SWEEP_SECRET` directly inside `cron.job`. Store both your base URL and `SWEEP_SECRET` in Supabase Vault:

```sql
SELECT vault.create_secret('https://your-domain.example', 'udyamsaheli_public_base_url');
SELECT vault.create_secret('replace-with-your-sweep-secret', 'udyamsaheli_sweep_secret');
```

### Step 3: Schedule the 1-Minute Sweep (`* * * * *`)

```sql
SELECT cron.schedule(
  'udyamsaheli-order-sweep',
  '* * * * *',
  $$
  SELECT net.http_post(
    url := (
      SELECT decrypted_secret
      FROM vault.decrypted_secrets
      WHERE name = 'udyamsaheli_public_base_url'
    ) || '/api/v1/internal/sweep',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        SELECT decrypted_secret
        FROM vault.decrypted_secrets
        WHERE name = 'udyamsaheli_sweep_secret'
      )
    ),
    body := '{}'::jsonb
  );
  $$
);
```

### Step 4: Inspect or Unschedule

```sql
SELECT jobid, jobname, schedule, active FROM cron.job WHERE jobname = 'udyamsaheli-order-sweep';
SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 10;
-- To pause/remove:
-- SELECT cron.unschedule('udyamsaheli-order-sweep');
```

---

## 3. Option 2: Vercel Cron (`vercel.json`) — Plan & Method Caveats

> `vercel.json` is intentionally **not** committed in Phase 2.

If you deploy on Vercel and later consider Vercel Cron:

```json
{
  "crons": [
    {
      "path": "/api/v1/internal/sweep",
      "schedule": "* * * * *"
    }
  ]
}
```

**Important Vercel Cron Caveats:**
1. **Plan Requirement:** Vercel Hobby accounts only allow cron expressions that run **once per day** (`0 * * * *` / daily). Running every minute (`* * * * *`) requires **Vercel Pro** (or Enterprise).
2. **HTTP Method & Secret Header Mismatch (`GET` + `CRON_SECRET` vs `POST` + `SWEEP_SECRET`):**
   - Native Vercel Cron always issues an HTTP **`GET`** request with `Authorization: Bearer <CRON_SECRET>`.
   - `/api/v1/internal/sweep` is strictly a **`POST`** endpoint authenticated against **`SWEEP_SECRET`**.
   - Therefore, if using Vercel Cron instead of Supabase `pg_cron` + `pg_net` (or an external `POST` scheduler like Upstash QStash / Cloudflare Cron Worker), you would need to adapt the trigger (e.g., an external `POST` cron or a thin authenticated `GET` wrapper aligning `CRON_SECRET`/`SWEEP_SECRET`). Using **Supabase `pg_cron` + `pg_net`** avoids this mismatch entirely.

---

## 4. Option 3 (Not Recommended — `D3-07` Caveats): GitHub Actions `schedule`

> **Strict Rule:** Do **NOT** commit `.github/workflows/*.yml` cron files for this sweep.

Per `extreme_edge_case_evaluation_report.md` (**`D3-07`**), GitHub Actions scheduled workflows are unsuitable for time-sensitive order expiry and browser notification retry sweeps because:
1. **`10–35 minute` scheduling drift:** GitHub Actions `on: schedule` jobs routinely experience 10–35 minutes of queue delay (especially around `:00`/`:05` top-of-hour boundaries), delaying browser alert retries and 24-hour order expiry transitions.
2. **Automatic disable after `60 days` without commits:** GitHub automatically disables scheduled workflows in repositories with no new commits for 60 consecutive days, silently halting production order expiry and notification retries.

---

## 5. Phase 3 Manual Verification Command

Once deployed with `.env` / production secrets configured, verify the sweep endpoint manually:

```bash
curl -X POST "https://<PUBLIC_BASE_URL>/api/v1/internal/sweep" \
  -H "Authorization: Bearer $SWEEP_SECRET" \
  -H "Content-Type: application/json"
```

Expected response (`200 OK`):

```json
{"expiredOrdersCount":0,"claimedNotificationsCount":0,"sentCount":0,"failedCount":0}
```
