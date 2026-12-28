# Order safety rollout

1. Back up the database and rehearse the migration on a separate staging instance. Pause checkout and order writes during the cutover so old application instances cannot create orders without snapshots. Review open orders with sellers before enabling payments. The backfill uses current profile details because previous revisions are unavailable. Completed historical orders have no backfilled private details.
2. Create the private quarantine bucket using the quarantine statement in `prisma/sql/supabase_setup.sql`. Check that anonymous and authenticated storage policies deny public access to it. Confirm the service role can move an object to quarantine and restore it.
3. Apply `npm run db:migrate:deploy` in the intended environment. Regenerate Prisma Client and release all app instances together. If rolling back, stop writes before switching versions. Preserve the new columns and payment records.
4. Schedule the authenticated POST in [cron setup](cron-setup.md). Check the X-Gallery-Sync-Failures response header and pending work photos after each run. Existing hidden gallery photos are queued for storage migration. Test previously shared links through the CDN. Already cached copies may persist until expiry or a provider purge.
5. Use separate seller and customer accounts to verify checkout retries, pending-order privacy, changed advance percentage, and profile changes after checkout. Confirm the customer sees the original pickup details only after acceptance for a home business. Verify cancellation hides them again.
6. For pickup payment, allow ready before payment. For an advance, confirm the advance or full amount before ready. For full upfront, confirm full receipt before ready. Completion requires full receipt for every policy. Check the cumulative confirmed amount in payment_events after each change. Seller confirmations are manual. Review existing unpaid completed orders separately.
7. Exercise concurrent checkout and block operations on staging PostgreSQL. Simulate a worker interruption, re-claim the notification, and verify a stale result cannot overwrite a newer attempt. A crash between provider acceptance and local persistence can still result in a duplicate message.
8. Run the normal production build and browser pilot against staging with real fonts, authentication and verified provider configuration.

## Staging verification

Use a separate branch deployment with a Clerk development instance and a staging Supabase project. Set the variables locally in an ignored .env.local file or inject them into the test runner. Keep all credentials out of screenshots, tickets, traces, and version control. Use a trusted staging host without a redirect to production.

1. Run npm run check:staging. The preflight reports missing configuration separately from provider connectivity. It checks the deployment health endpoint, scheduler protection, Clerk instance access, PostgreSQL migration history, row security and bucket visibility. It checks the presence of Twilio credentials and Clerk webhook configuration without sending a message. A successful preflight still requires the live exercises below.
2. Run npm test with TEST_DATABASE_URL pointing to a dedicated migrated PostgreSQL database whose name includes a separate test segment such as app_test. This suite creates and removes fixtures. Supply a disposable Supabase project for the anonymous upload check. The public media bucket should reject anonymous writes and listing. Confirm that udyamsaheli-quarantine is private and has no public access policies.
3. Set PLAYWRIGHT_BASE_URL and E2E_STAGING_ORIGIN to the same HTTPS origin. Run npm run test:e2e with Chromium. For the order pilot, set E2E_ALLOW_TEST_ORDERS=true only on isolated fixtures. Use two different Clerk test users. Use an email-only customer account and enter a test Indian pickup number at checkout. The home-based seller must have an active shop with verified WhatsApp, advance or full upfront pricing, a dummy UPI ID, and one available product. Use English in the seller studio. This pilot creates a real test order, can send a WhatsApp alert and manually marks the test order paid. No bank transfer takes place.
4. Verify the WhatsApp authentication template with variable 1 for the code. The utility template uses variable 1 for order number and variable 2 for the order ID in the seller dashboard URL. Confirm the sender is approved and both recipients opted in. Verify a signed callback at /api/v1/webhooks/twilio-status and check delivered and undelivered receipts. Confirm Clerk user updates and deletions on disposable accounts through /api/v1/webhooks/clerk. Verify cache expiry after deletion and profile edits.
5. Review the scheduler execution history and verify that a due order expires and a hidden photo moves to quarantine. A nonzero X-Gallery-Sync-Failures indicates a failed retry or unavailable queue. Rehearse unhide and check public access through both old and fresh links. Test the three payment policies separately before approving release.

### Configuration names

- STAGING_DATABASE_URL
- STAGING_SUPABASE_URL
- STAGING_SUPABASE_SERVICE_ROLE_KEY
- STAGING_SUPABASE_STORAGE_BUCKET
- TEST_SUPABASE_URL
- TEST_SUPABASE_ANON_KEY
- TEST_SUPABASE_STORAGE_BUCKET
- E2E_STAGING_ORIGIN
- PLAYWRIGHT_BASE_URL
- E2E_ALLOW_TEST_ORDERS
- E2E_CUSTOMER_CLERK_ID
- E2E_SELLER_CLERK_ID
- E2E_STORE_SLUG
- E2E_PRODUCT_TITLE
- E2E_EXPECTED_ADDRESS
- E2E_EXPECTED_UPI_ID
- E2E_CHROME_PATH
- TWILIO_ACCOUNT_SID
- TWILIO_AUTH_TOKEN
- TWILIO_WHATSAPP_FROM
- TWILIO_VERIFY_CONTENT_SID
- VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT (HTTPS site or mailto contact)

### Seller order alerts

Generate a separate key pair per environment with `npx web-push generate-vapid-keys`. Keep the private key on the server. Apply the seller push migration and use HTTPS or localhost. Open Seller Orders, choose Enable notifications and allow this site in the browser. On iPhone or iPad use the installed Home Screen app. Each browser opts in separately. Signing out stops new deliveries to that session.

Use a new order from a second account. Confirm a single browser alert opens the correct seller order, including when the dashboard tab is closed. Replay the checkout with the same idempotency key and confirm there is no second alert. Turn off alerts and check that the browser is unsubscribed. WhatsApp remains available for seller verification and manual chats.

- TWILIO_ALLOW_SANDBOX_BODY
