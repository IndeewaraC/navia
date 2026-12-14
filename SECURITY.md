# Security configuration

The security changes must be deployed together with `supabase/migrations/20261213182042_secure_request_boundaries.sql`. Validate database migrations with separate fixture users in hosted staging before applying them to production.

## Deployment

1. Create a Cloudflare Turnstile widget for the production and preview domains. Add its public site key as `NEXT_PUBLIC_TURNSTILE_SITE_KEY` in the deployment environment. This variable is embedded at build time.
2. In Supabase Authentication → Bot and Abuse Protection, enable CAPTCHA, select Cloudflare Turnstile, and save the widget's secret key. The secret belongs in Supabase, never in a `NEXT_PUBLIC_` variable. Supabase must validate CAPTCHA itself so calls made directly to its Auth API receive the same protection.
3. Ensure `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are configured. The service key is server-only and is required for shared rate limits and receipt recovery.
4. Set a random `CRON_SECRET` of at least 32 bytes, for example using `openssl rand -hex 32`. Configure `GMAIL_USER` and `GMAIL_APP_PASSWORD` if weekly reports are enabled. A missing or shorter secret returns 503; incorrect authorization returns 401 before any privileged clients are created.
5. Apply the security migration through the project's database deployment process, then deploy the application. Also apply `supabase/migrations/20261213200319_allow_manual_receipt_totals.sql` to replace the legacy receipt arithmetic constraint: manual totals and later edits must remain independent of known item prices. Check both migrations in staging first. Existing invalid ownership references, oversized receipts, or nonpositive final totals make validation fail without deleting or repairing data. Run each migration transactionally, as Supabase migrations do.
6. Test login, signup, code resend, receipt create/edit/delete/Undo, ordinary expenses, project funds, and transfers with test accounts. Use separate accounts to verify that foreign account and project IDs are rejected. Check that direct RPC calls to `get_pay_cycle_status` fail for both anonymous and authenticated users.

Enabling CAPTCHA before deploying the matching frontend can interrupt sign-in. Coordinate the changes during rollout. A production build without a site key rejects OTP dispatch; unavailable database counters return 503 instead of allowing unthrottled requests.

## Project funding history migration

Apply `supabase/migrations/20261214010000_project_funding_history.sql` after the existing security migration and before deploying the funding-history UI. Validate it with fixture users in staging first. It preserves existing savings as undated opening balances and records subsequent increases with a database timestamp. The migration locks project writes briefly while installing the history table and triggers, so the initial balance and later contributions cannot overlap or leave a gap.

History reads require project ownership and row-level security. Authenticated clients can read their own entries but cannot insert, edit, or delete history directly. A private trigger saves each added amount in the same transaction as the project balance update; failure to save history rolls back the balance update. Project edits do not create funding entries. No account or ledger entries are changed.

## Limits

| Operation | Shared limits |
| --- | --- |
| Send OTP | One per email per 60 seconds; five per email per hour; ten per IP per ten minutes; fifty per IP per hour |
| Verify OTP | Ten per email per minute; thirty per IP per minute |
| Application writes | Sixty per user per minute; one thousand per user per day |
| Direct receipt writes | Sixty inserts/updates per user per minute; one thousand per user per day |

Rate-limit responses include `Retry-After`. IPv6 addresses share an IP bucket within a /64. IP limits use Vercel's forwarded headers only when `VERCEL=1`; local requests share one local bucket. A different hosting proxy needs an explicitly trusted client-IP source before deployment there.

Counter identities are HMACs, not raw emails or IP addresses. Counters live in a private schema, use atomic PostgreSQL updates, and expire automatically. Each request removes up to 100 expired counters. Changing the service key resets application bucket identities.

Most JSON bodies are limited to 16 KiB, receipt creation to 256 KiB, and signed receipt recovery to 2,000,256 bytes to retain compatibility with older Undo tokens. Receipt creation allows up to 500 items, store names up to 120 characters, item names up to 200 characters, and item IDs up to 128 characters. The database also caps receipt JSON size and item count for direct API writes. These limits bound individual writes; they are not a total account-storage quota or a replacement for platform traffic controls.

Transaction references use composite foreign keys containing `user_id`. Legacy expense projects, exempt projects, source/destination accounts, and receipt transaction links must belong to the same user. Destination accounts are now retained on transfer records. Deleting a project clears only its reference, preserving transaction ownership.

Pages return `Content-Security-Policy: frame-ancestors 'none'; object-src 'none'; base-uri 'self'` and `X-Frame-Options: DENY`. This policy prevents framing; it is not a complete script-execution policy.

## Checks

Run `npm ci`, `npm audit`, `npm test`, `npm run build`, and `npx tsc --noEmit --incremental false`. The security workflow checks dependencies on pushes, pull requests, and weekly schedules. The tests run locally without sending email or modifying production data.

`npm run test:security:browser` uses a production build with a fixture Turnstile site key and intercepts the challenge script and OTP requests. Build with `NEXT_PUBLIC_TURNSTILE_SITE_KEY=security-fixture-site-key` for this suite. It verifies framing rejection, token submission, and resend throttling without contacting authentication services. The workflow supplies isolated fixture settings for the build and browser server.

The IMAP test dependency has a scoped override to a patched Semver 5 release. Cucumber has a scoped Glob 14.0.9 override to fix advisories without replacing Cucumber's major version. Recheck these overrides when upgrading their parent packages.

Provider references: [Supabase CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha), [Supabase Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits), [Vercel request headers](https://vercel.com/docs/headers/request-headers), [Next.js headers](https://nextjs.org/docs/app/api-reference/config/next-config-js/headers).
