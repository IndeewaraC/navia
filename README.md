Navia Engine ⚡️
Navia is a privacy-first, self-managed financial tracking web application. Built on the concept of a "Zero-Trust Privacy Vault," it empowers users to manually track their daily operational expenses, manage multi-stop grocery lists, and allocate funds to custom savings goals without ever linking to a real-world bank account or sacrificing sensitive data.

Whether you want to stop overspending on credit cards, avoid "checkout shock" at the grocery store, or simply take manual ownership of your financial history, Navia provides a clean, visual command center to keep your spending on track.

Core Features
Zero Bank Integrations: Absolute privacy. You manage your ledger manually; no bank logins, no external syncing, and no scraped data. You can even use dummy names for ultimate anonymity.

Custom Payment Methods: Define your own funding sources (e.g., Everyday Rewards Card, Cash Wallet) and set strict routine monthly limits for each.

Dual-Layer Budgeting: Visually track your daily "safe-to-spend" runway via a live color-coded gauge (Emerald → Amber → Rose) independently from your fixed bills.

Offline-Ready Groceries: Build shopping lists, track per-item prices, and monitor your cart total in real-time, even in supermarket cell reception dead zones.

The Stability Vault: Shield funds for long-term goals or unexpected expenses (like car repairs) from your daily operational budget using exempt projects.

Project contributions are manual tracking entries. **Add Funds** increases a project's saved amount without requiring a checking account, deducting an account balance, or creating a ledger transfer. Operational budgets and existing financial history are unaffected.

Select a Stability Vault project's summary to expand or collapse its funding history. Each new addition shows its amount and the date and time it was saved, newest first, in Winnipeg time. Savings recorded before history tracking began appear as an **Earlier balance**, with **Dates not recorded**; individual older deposits cannot be reconstructed from a saved total.

Receipt and ledger dates display the recorded calendar day consistently across browser time zones. Date-only values are not converted into the previous day's local time.

Monthly Reset Dates: Choose the exact date for each month's next budget reset. Spending carries forward until midnight in Winnipeg on that date. Changing the next date preserves the current cycle start; transaction history remains available after a reset. After the chosen date, set your next reset in Settings. No extra 14-day or calendar-month resets are inferred.

The current cycle start is saved as the `navia_budget_cycle_start` user preference using Supabase Auth metadata. Existing monthly configurations initialize from the previous month's matching date once. Dashboard totals and expense alerts share this saved start and the same Winnipeg calendar date; no database schema migration is required.

Settings also exposes **Current Cycle Start Date** for correcting an inferred start or including earlier transactions. A past Anchor Pay Date is authoritative even if a later start was previously saved. For example, an October 2 anchor includes October 2 through today in both operational spending and each funding source's remaining limit. A future Anchor Pay Date schedules the next reset without moving the chosen current start.

## Issues and releases

Use [GitHub Issues](https://github.com/IndeewaraC/navia/issues) to report and track bugs. Each release tracker links its bug reports, acceptance criteria, validation and production commit. Close bug reports after the deployment succeeds and the evidence is recorded.

- [Release 0.1.1 — receipt dates and manual project funding](https://github.com/IndeewaraC/navia/issues/10): #11 and #12.
- [Previous production budget-cycle hotfixes](https://github.com/IndeewaraC/navia/issues/6): #7, #8 and #9.
- [Release history](CHANGELOG.md).

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

Use Node.js 22.24.0 or a newer Node 22 release. `.nvmrc` pins 22.24.0 for local development and CI; with a Node version manager, install and select that version before running `npm ci`. Its bundled IANA timezone data must be 2026e or newer; check it with `node -p "process.versions.tz"`. A higher Node major version can still bundle older timezone data. Manitoba moved to year-round UTC−5 in November 2026, so older timezone data can reset budgets an hour late. See the [Manitoba time-change guidance](https://www.gov.mb.ca/timechange/).

See [security configuration](SECURITY.md) for the required database migration, CAPTCHA settings, and production secrets.

Run `npm test` for the unit tests. Before running the Playwright 1.66 suites, install their matching browsers with `npx playwright install chromium webkit`. Then run `npm run test:mobile` and `npx playwright test --config e2e/analyze.config.ts`. The security browser suite requires `npm run build` before `npm run test:security:browser`.

Use Playwright's default local browser cache. On Windows, a custom `PLAYWRIGHT_BROWSERS_PATH` must point to a drive that preserves precise file timestamps, such as NTFS. Drives that round timestamps can cause `Unable to update lock within the stale threshold` during installation; clear that override or choose an NTFS location and rerun the install command.

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
