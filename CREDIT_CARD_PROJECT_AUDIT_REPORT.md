# Credit Card Management System — Complete Technical Audit Report

Audit date: 12 December 2026 (system date of the test machine)
Auditor role: Senior Software Engineer / QA Engineer / Backend Architect / Database Engineer / Security Auditor
Method: Source code was read. The project was built and run. A throw-away PostgreSQL 17 database and the production Next.js server were used. Automated API test scripts were executed against the running server. Test data were dummy data only. No real card number, CVV, PIN, or payment credential was used or is shown in this report.

Important limits:

- No project source file was changed during the audit. Only `node_modules/` (from `npm install`) and `.next/` (from `npm run build`) were created inside the project folder. Audit test scripts were kept outside the project folder in the workspace `.freebuff/` folder.
- Pages were not visually tested in a browser. Where a claim is based only on code reading, this report says `NOT VERIFIED` for the visual part.
- Email was not tested. No Gmail credentials were set. Email delivery is `NOT VERIFIED`.
- There are no project tests in the repository. All test results below come from audit scripts that were actually run.

---

## 1. Project overview

This is a simulated (demo) credit card management system for a bank. It is not connected to a real card network or a real payment gateway.

The system has four user roles:

| Role | Main work |
|---|---|
| ADMIN | Creates customer and staff login accounts. Views account totals. |
| EMPLOYEE | Requests new credit cards. Records transactions and payments. Imports Excel files. |
| MANAGER | Approves or blocks cards. Views risk analysis. Views customers. |
| CUSTOMER | Views own cards, transactions, statements, and payments. Read-only. |

Main workflow (verified by API tests):

1. Admin creates a customer and staff accounts.
2. Employee requests a credit card. The card starts as `PENDING_APPROVAL`.
3. Manager approves the card. The card becomes `ACTIVE`.
4. Employee records purchases, refunds, or reversals.
5. The system creates a billing statement for each 7-day period. Due date = period end date + 15 days.
6. Employee records payments against a statement. Statement status becomes `DUE`, `PARTIAL`, `PAID`, or `OVERDUE`.
7. Manager views rule-based risk levels (`HIGH`, `MEDIUM`, `LOW`) and can block a card.

The system has no real card number. A card is identified only by an internal numeric `Card_ID`. This is correct for a simulation and is a positive security point.

---

## 2. Actual tech stack

Versions below are from `package.json` in the repository (not from memory):

| Layer | Technology | Version in `package.json` |
|---|---|---|
| Framework | Next.js (App Router, API Routes) | `16.3.5` |
| Frontend library | React / React DOM | `19.2.8` |
| Language | TypeScript | `^5` |
| Styling | Tailwind CSS | `^4` (via `@tailwindcss/postcss`) |
| Database | PostgreSQL | No server version pinned in repo. Audit used PostgreSQL 17.12 (throw-away local instance). README says Neon (hosted PostgreSQL). |
| DB client | `pg` (node-postgres) | `^8.23.0` |
| Auth | `jose` (JWT, HS256) + `bcrypt` password hashing | `jose ^6.2.12`, `bcrypt ^6.0.0` |
| Excel import | `xlsx` (SheetJS) | `^0.18.5` |
| Email | `nodemailer` (Gmail SMTP) | `^10.0.14` |
| Env file loading in scripts | `dotenv` | `^18.0.1` |
| Scheduler | Vercel Cron (`vercel.json`, daily `30 18 * * *`) | — |
| Lint | ESLint | `^9`, `eslint-config-next 16.3.5` |

Verified runtime used for the audit: Node `v24.20.0`, npm, production server (`next start`) on port 3100, PostgreSQL on port 55432.

There is no test framework in `package.json`. There is no unit test, integration test, or end-to-end test file in the repository.

Scripts in `package.json`: `dev`, `build`, `start`, `lint` only.

---

## 3. Folder structure

Actual structure (audit listing, `node_modules/` and `.next/` omitted):

```
credit-card-management-system-main/
├── app/
│   ├── layout.tsx                  # Root layout. Still has default "Create Next App" metadata.
│   ├── page.tsx                    # Root page (redirects to /login)
│   ├── login/page.tsx              # Unified login page for all roles
│   ├── admin/
│   │   ├── page.tsx                # Admin dashboard / account totals
│   │   ├── customers/page.tsx      # Admin customer creation list
│   │   └── staff/page.tsx          # Admin staff creation list
│   ├── customer/
│   │   ├── page.tsx                # Customer dashboard (own cards)
│   │   └── cards/[cardId]/page.tsx # Card detail: transactions, statements, payments
│   ├── employee/
│   │   ├── page.tsx                # Employee dashboard / customer search
│   │   ├── cards/new/page.tsx      # Request a new card
│   │   ├── transactions/new/page.tsx
│   │   └── payments/new/page.tsx
│   ├── manager/
│   │   ├── page.tsx                # Approvals + risk analysis
│   │   ├── customers/page.tsx
│   │   └── cards/[cardId]/page.tsx # Card review, block/close
│   └── api/                        # 16 route files (see Section 10)
│       ├── accounts/route.ts
│       ├── auth/{login,logout,me}/route.ts
│       ├── billing/route.ts
│       ├── billing/cron/route.ts
│       ├── cards/route.ts
│       ├── customers/route.ts
│       ├── merchants/route.ts
│       ├── payments/route.ts
│       ├── payments/import/route.ts
│       ├── risk-analysis/route.ts
│       ├── staff/route.ts
│       ├── test-db/route.ts        # Public debug endpoint (see security section)
│       ├── transactions/route.ts
│       └── transactions/import/route.ts
├── components/                     # Sidebar, Topbar, DataTable, FormInput, Modal, StatusBadge
├── database/
│   └── schema.sql                  # 9 tables, constraints, unique billing period. No migrations.
├── lib/
│   ├── api.ts                      # Frontend API client helpers
│   ├── auth.ts                     # JWT cookie session (jose, HS256, 1 day)
│   ├── db.ts                       # pg Pool from DATABASE_URL, timezone Asia/Kolkata hardcoded
│   ├── types.ts                    # TypeScript interfaces/enums
│   └── services/                   # account, audit, billing, card, customer, email,
│                                   # merchant, payment, riskAnalysis, staff, transaction
├── public/                         # Default Next.js SVG assets (placeholder files)
├── scripts/
│   └── create-admin.js             # Bootstrap script for the first ADMIN account
├── test-date.js                    # Leftover scratch file (date formatting experiment). Dead file.
├── vercel.json                     # Daily cron to /api/billing/cron
├── next.config.ts, postcss.config.mjs, eslint.config.mjs, tsconfig.json
├── package.json, package-lock.json
└── README.md
```

Unused / placeholder / dead items found:

- `test-date.js` — scratch file, not imported anywhere. Dead code.
- `public/*.svg` — default Next.js starter assets, not used by the app.
- `app/layout.tsx` metadata still says `Create Next App` / default description. Placeholder text shipped to users.
- `lib/api.ts` helper `loginUser` is not used by the login page (the page does its own `fetch`). Duplicate logic. Code-read finding.
- `components/Topbar.tsx` imports `StatusBadge` but never uses it (lint warning).

Environment variables (from README and code): `DATABASE_URL` (required), `SESSION_SECRET` (required, min. 32 chars), `CRON_SECRET` (required), `ADMIN_USERNAME` / `ADMIN_PASSWORD` (required by bootstrap script), `GMAIL_USER` / `GMAIL_APP_PASSWORD` (optional, email). No `.env.local` file exists in the downloaded repo — the user must create it. `lib/db.ts` hard-codes session timezone `Asia/Kolkata`; there is no SSL option in code (the README relies on `?sslmode=require` in the Neon URL).

README accuracy: The README is mostly accurate. Roles, tables, weekly billing (7-day periods from `Issue_Date`, due date +15 days), endpoints table, and setup steps match the code. Gaps in the README: it does not mention the public `/api/test-db` endpoint, it does not warn that `schema.sql` fails if run twice, and it does not warn that payment Excel import is broken (see Bug B2). The README correctly states limitations: no live card network, rule-based (not ML) risk, no merchant UI.

---

## 4. Architecture explanation

The project is a single Next.js application. The same server serves the pages and the API. There is no separate backend server and no separate frontend app.

Layers:

1. **Presentation** — React Client Components under `app/<role>/`. Each role has its own pages. Shared UI is in `components/` (Sidebar, Topbar, DataTable, FormInput, Modal, StatusBadge).
2. **API layer** — Next.js Route Handlers under `app/api/*/route.ts`. Each handler checks the session, checks the user role, reads input, calls one service function, and returns JSON.
3. **Service layer** — `lib/services/*.ts`. This is where the business rules live: card, transaction, billing, payment, riskAnalysis, customer, staff, account, merchant, audit, email.
4. **Auth layer** — `lib/auth.ts`. `jose` signs an HS256 JWT. The JWT is stored in an `httpOnly` cookie named `session`, expiry 1 day, `sameSite: lax`, `secure` only when `NODE_ENV=production`. There is no `middleware.ts`; every route must call `getSession()` itself.
5. **Data layer** — `lib/db.ts` creates one `pg` connection pool from `DATABASE_URL`. Services use parameterized SQL (`$1, $2, ...`). Money columns are `DECIMAL(12,2)` in PostgreSQL, but JavaScript code converts them to `Number()` (float) — see financial audit.
6. **External** — Vercel Cron calls `GET /api/billing/cron` daily. `lib/services/email.ts` sends Gmail SMTP email with `nodemailer` when Gmail env vars are set.

Transaction handling is done manually in services: `BEGIN` → queries (sometimes `SELECT ... FOR UPDATE` to lock a row) → `COMMIT` / `ROLLBACK`. This is good practice and was verified by tests (for example, concurrent-spend protection on the single-transaction path).

Weak architectural points:

- Every API route repeats the same session/role check by hand. One forgotten check creates a public endpoint. This already happened: `/api/merchants` GET has no session check, and `/api/test-db` is fully public.
- `GET /api/billing` writes to the database (generates statements, marks overdue). A read request has write side effects. This is slow and can race.
- Error handling is inconsistent: services throw plain `Error`. Most routes catch everything and return `500` with a generic message. Only a few paths return precise `400/404` errors.
- ID generation for customers/staff uses a check-then-insert loop with `Math.random()` on the pool (not inside the insert transaction). It works at low volume but can race under concurrent requests.

---

## 5. Frontend-to-backend-to-database flow

Verified example flow (each step was executed by the audit API tests; page rendering itself is `NOT VERIFIED` in a browser):

1. User opens `/` → server redirect `307` to `/login` (verified by HTTP check).
2. Login page posts `{username, password}` to `POST /api/auth/login`.
3. The route looks up `USER_ACCOUNT`, compares the password with `bcrypt.compare`, creates a JWT cookie, and returns the user role.
4. The browser goes to the role dashboard (`/admin`, `/employee`, `/manager`, or `/customer`). Pages fetch JSON from `/api/...` routes using the cookie.
5. API route calls `getSession()`. If there is no valid cookie → `401`. If the role is wrong → `403`.
6. Service runs parameterized SQL on the `pg` pool. Card status changes also insert one row into `AUDIT_LOG` in the same database transaction.
7. Frontend receives JSON and renders it with React components.

Role protection note: protection is per API route only. There is no middleware and the pages are client components. A logged-out user can still load the HTML shell of a dashboard page; the API returns `401` and the page should then send the user to login. Visual behaviour in a browser is `NOT VERIFIED`.

Main flows verified end to end through the API: login → create customer/staff → create card (PENDING) → manager approves (ACTIVE) → record purchase → generate statement → record payment → statement status changes → manager risk view → manager blocks card → further transactions are rejected with `400`.

---

## 6. All implemented features

Verified by execution (API level) unless marked:

- Login with username/password for all 4 roles. Wrong password → `401`. `bcrypt` hash storage. JWT `httpOnly` cookie, 1-day expiry.
- Logout and `GET /api/auth/me` (returns username, name, role).
- Admin creates customers (auto ID `CUSxxxxxxx`) and staff (`EMP...`/`MGR...`, role must be `EMPLOYEE` or `MANAGER`).
- Employee creates a card request → status `PENDING_APPROVAL`. Zero credit limit → `400`.
- Manager lists pending cards, approves card → `ACTIVE`, blocks card → `BLOCKED`, closes blocked card → `CLOSED` (transition rules enforced in `lib/services/card.ts`).
- Single transaction recording by EMPLOYEE: `PURCHASE`, `REFUND`, `REVERSAL`. Checks: card exists (`404`), card is `ACTIVE`, amount > 0, purchase does not exceed available credit (card row is locked with `FOR UPDATE`). Verified at the exact boundary: buy 600 + buy exactly remaining 400 on a 1000 limit → both `201`; next 0.01 → rejected.
- Weekly billing: 7-day periods anchored to card `Issue_Date`. Due date = period end + 15 days. Empty periods are skipped. No duplicate periods exist (unique constraint + test). Past-due unpaid statements become `OVERDUE`.
- Payments by EMPLOYEE against a statement: partial payment accepted, statement → `PARTIAL`. Completing payment → `PAID`. Zero/negative payment → `400`. Overpayment is blocked by the outstanding-amount check (but with wrong HTTP status, see bugs).
- Transaction Excel import (EMPLOYEE): validates all rows first; one bad row → `400` and nothing is inserted (atomic). Valid file → `201`.
- Risk analysis (MANAGER): outstanding = net transactions − SUCCESS payments; utilization %; rule-based `HIGH/MEDIUM/LOW`. The audit recomputed outstanding from the database for every card — values matched exactly.
- Audit log: one `AUDIT_LOG` row is written in the same transaction as each card status change, with staff ID, card ID, new status as action, and optional reason.
- Cron endpoint: `401` without secret; with `Bearer CRON_SECRET` → `200`, generates statements and reports email counts.
- Customer self-service reads (own cards/transactions/statements) and IDOR protection (see Section 13).

Frontend screens present in code (backend integration verified through the same APIs; visual rendering `NOT VERIFIED`): unified login, admin dashboard/customers/staff, employee dashboard/customer search/new card/new transaction/new payment, manager approvals/risk list/customers/card detail, customer dashboard/card detail, shared sidebar/topbar/table/form/modal components.

---

## 7. Features that are partially implemented

| Feature | What works | What is partial/broken |
|---|---|---|
| Billing statement generation | 7-day periods, due date +15 days, overdue marking, no duplicates | A statement is also created for the current, not-yet-finished period. After that, later transactions in the same period do **not** update the statement. Example verified: statement amount stayed `1000.00` after a 50 REFUND dated inside the already-billed period; audit recomputation found a statement of `0.30` whose period ledger sum was `10.30`. `GET /api/billing` also generates data on every read (write side effect). |
| Payment recording | Partial/full payments work for round amounts | Float money bug (0.10 + 0.20 does not close a 0.30 statement — verified). Overdue-statement status bug: a partial payment on an `OVERDUE` statement flips it to `PARTIAL` (verified) because `lib/services/payment.ts` reads `statement.due_date` but never selects `Due_Date`, so `dueDate` is an Invalid Date and the overdue branch is never taken. |
| Payment Excel import | File reading and per-row validation exist | Broken for real Excel dates: `normalizeDate()` in `app/api/payments/import/route.ts` builds strings with spaces (`` `${y} -${m} -${d} ` ``). PostgreSQL rejects `"2026 -12 -12 "` and the API returns `500` with the raw database error. No valid payment import was possible in the audit test. |
| Transaction Excel import | Valid files import; invalid files rejected atomically | **Credit-limit bypass (verified):** imported a 100,000 purchase on a card with limit 500 → `201`, card outstanding became `100000.00`. The import route checks card status and merchant existence only; it never checks available credit and never locks the card row. |
| Email reminders | Cron calls the email service; counts are returned | `NOT VERIFIED`. No Gmail env vars were set in the audit. With no env vars the cron returned `emailsFound: 0, emailsSent: 0` and still `200`, so a misconfigured deployment fails silently. The reminder-selection SQL in `lib/services/email.ts` was read but not proven with real addresses. |
| Error handling | Many routes return proper `400/401/403/404` | Business-rule errors from services become `500` (see Section 9, Bug B1). Clients cannot tell "duplicate user" from "server crash". |
| Frontend | All role pages and forms exist and call real APIs | Visual/responsive behaviour `NOT VERIFIED` (no browser test). Code-read defects: customer card link href has a trailing space (`` `/customer/cards/${card.id} ` ``); login page logs the full login response to the browser console; default Next.js metadata title still shown. |

---

## 8. Missing features

Confirmed absent (searched code + schema + README):

- **Self-registration** — no sign-up page or endpoint. Admin creates every account.
- **Password change / password reset / forgot-password flow** — none.
- **Profile / account settings page** — none for any role.
- **Card unblock** — transitions are only `PENDING_APPROVAL → ACTIVE → BLOCKED → CLOSED`. A blocked card can never become active again, although the manager UI text says "until unblocked". One-way trap.
- **Card application rejection** — a pending card cannot be rejected; manager can only approve or leave it pending.
- **EMI conversion / instalments** — no EMI code, table, or UI anywhere.
- **Minimum amount due** — statements store only the full `Transaction_Amount`. There is no minimum-due concept, no interest, no late fee.
- **Merchant management UI** — merchants must be inserted by SQL (README admits this). The transaction import does not check credit limit, but merchant existence is checked.
- **Real card number / payment gateway** — by design (simulation). No PAN, CVV, or PIN exists anywhere. This is correct for a demo.
- **Notifications page, statements download (PDF/Excel), transaction search/filter UI for customers** — none.
- **Database migrations and seed script** — only `database/schema.sql` + manual merchant inserts.
- **Automated tests** — none in the repository.
- **Rate limiting / login lockout** — none (see Section 13).
- **`middleware.ts` route protection** — none; protection is hand-written per route.

---

## 9. Broken features and bugs

### B1 (P1) — Business errors return HTTP 500 instead of 4xx
Root cause (code): services throw plain `Error("...")`; routes catch all errors and return `500` with a generic message. PostgreSQL error codes (`23505` unique violation, `23503` foreign-key violation) are never mapped.

Verified actual vs expected:

| Case | Expected | Actual (verified) |
|---|---|---|
| Duplicate username | `409` | `500 {"error":"Failed to create customer."}` |
| Duplicate email | `409` | `500` (same) |
| Card for unknown customer `CUS0000000` | `400/404` | `500 {"error":"Failed to create card."}` |
| Invalid transition `ACTIVE → CLOSED` | `400` | `500 {"error":"Failed to update card status."}` |
| Purchase above available credit | `4xx` with message | `500 {"error":"Failed to create transaction."}` (the useful message "Transaction exceeds available credit..." is lost) |
| Negative amount −50 | `400` | `500` |
| Unknown merchant `999999` | `400/404` | `500` |
| Invalid type `HACK` | `400` | `500` |
| Overpayment by 0.01, payment on PAID statement | `400` | `500 {"error":"Payment amount exceeds the outstanding amount."}` — logic blocks the payment correctly, but status is `500` |
| Malformed JSON body | clean `400` | `500` (no crash; server stayed up) |

This bug affects almost every write endpoint. It is the single most visible defect.

### B2 (P0) — Payment Excel import is broken for real spreadsheet dates
`normalizeDate()` in `app/api/payments/import/route.ts` (lines ~308–320) returns strings like `"2026 -12 -12 "` (spaces around the dashes, trailing space). Verified result: `500 {"error":"invalid input syntax for type date: \"2026 -12 -12 \""}`. The raw PostgreSQL error is also leaked to the client. A valid payment file cannot be imported.

### B3 (P0) — Transaction Excel import bypasses the credit limit
Verified: purchase import of `100000` on a card with credit limit `500` returned `201` and the card outstanding became `100000.00` (200× the limit). The import route (`app/api/transactions/import/route.ts`) checks only: card exists, card status is `ACTIVE`, merchant exists. It does not compute available credit and does not lock the card row. Single transactions are protected; imports are not. Any employee with a spreadsheet can create unlimited debt.

### B4 (P1) — Floating-point money breaks real payments
Code converts `DECIMAL` to JavaScript `Number()` everywhere and compares with `===`:
`newAmountPaid === transactionAmount` (payment.ts) and `data.amountPaid > outstandingAmount` where `outstandingAmount = transactionAmount - currentAmountPaid`.

Verified: purchases 0.10 + 0.20 created a correct `0.30` statement. Payment 0.10 accepted. Payment 0.20 was then **rejected** with "Payment amount exceeds the outstanding amount" because `0.30 − 0.10 = 0.19999999999999998` in float. The statement stayed `PARTIAL` forever — the customer can never finish paying it through the API. Round amounts (250 + 750 = 1000) work, which is why this bug hides in casual demos.

### B5 (P1) — Partial payment silently "un-overdues" a statement
`lib/services/payment.ts` selects only `Statement_ID, Card_ID, Transaction_Amount, Amount_Paid` but then reads `statement.due_date`. It is always `undefined` → `new Date(undefined)` is Invalid Date → `today > dueDate` is always false → a partial payment on an `OVERDUE` statement sets status `PARTIAL`. Verified in database: statement went `OVERDUE → PARTIAL` after a 100 payment on a 500 overdue statement. Overdue debt becomes invisible to the overdue filters.

### B6 (P2) — Statements never change after generation
Once a statement row exists for a period, later transactions dated inside that period (including refunds and imports) do not update it. Verified two ways: (1) a REFUND of 50 dated inside an already-generated period left the statement at `1000.00`; (2) audit recomputation found statement `0.30` vs period ledger sum `10.30` on the same card. Statement totals therefore drift from the ledger whenever data arrives late or by import. Also, a statement is generated for the current unfinished period (verified: period `2026-12-12 → 2026-12-18` created on 2026-12-12 with only that day's transactions), so even normal same-week activity after the first page view is excluded.

### B7 (P2) — `GET /api/billing` writes to the database
Every billing read runs `generateWeeklyBillingStatements()` (insert statements + update overdue) before returning data. GET with side effects: slow, surprising, and race-prone under concurrent reads. The unique constraint prevents duplicate periods (verified: no duplicates), but the design is still wrong.

### B8 (P2) — Blocked cards can never be unblocked; pending cards can never be rejected
Transition table in `lib/services/card.ts` allows only three moves. The manager confirmation modal text promises "until unblocked", but no unblock path exists in API or UI. Operational dead end for a mistaken block.

### B9 (P2) — Public debug/info endpoints
- `GET /api/test-db` — no auth. Returns database server time (`{"success":true,"time":...}`, verified). A leftover debug endpoint in production code.
- `GET /api/merchants` — no session check at all (code). Returns the merchant list to anonymous users. Low sensitivity, but it proves the missing-middleware risk.

### B10 (P3) — Small code/UI defects (code-read, some verified)
- `app/customer/page.tsx`: card link href ends with a space (`` `/customer/cards/${card.id} ` ``). Browsers usually trim it, but it is sloppy and can break some navigations.
- Login page: `console.log("LOGIN RESPONSE:", ...)` prints the login response (including role/user data) to the browser console.
- `app/layout.tsx`: default `Create Next App` metadata title/description.
- `test-date.js`: dead scratch file in repo root.
- Manager customers page search promises name search, but `GET /api/customers?search=` matches `Customer_ID` only (`ILIKE` on ID). Code-read finding.
- Employee role is blocked from `GET /api/transactions` (`403`, verified) even though employees record transactions; read-back for employees is intentionally denied. Not a bug, but the employee UI flow depends on it — visual behaviour `NOT VERIFIED`.

### Test-harness artifacts (not project bugs)
The first audit suite had 3 harness mistakes, corrected by a second clean suite: an unlabelled probe purchase of 10 changed the expected available credit (8800 → 8790), one probe looked for a December statement on a November card, and one check asserted "at least 5" audit rows where exactly 4 were correct. Audit results below separate real failures from these artifacts.

---

## 10. API endpoint documentation

All 16 route files under `app/api/`. Auth = session cookie required unless stated. "Verified" means the audit executed the call.

| # | Method & URL | Purpose | Auth / Roles | Request | Response | DB operations | Validation / errors | Verified |
|---|---|---|---|---|---|---|---|---|
| 1 | `POST /api/auth/login` | Log in | Public | JSON `{username, password}` | `200` + `httpOnly` JWT cookie; `401` bad credentials | SELECT USER_ACCOUNT; bcrypt compare | Wrong password `401`; SQL-injection string `401` (parameterized) | Yes |
| 2 | `POST /api/auth/logout` | Log out | Authenticated | — | Clears cookie | None | — | Code-read |
| 3 | `GET /api/auth/me` | Current user | Authenticated | — | `{username, name, role}`; `401` if no/tampered cookie | None (JWT payload) | Tampered JWT → `401` | Yes |
| 4 | `GET /api/accounts` | All accounts or counts (`?summary=true`) | ADMIN only | Query param | JSON list/counts; `403` other roles | SELECT USER_ACCOUNT/CUSTOMER/STAFF | Employee → `403` | Yes |
| 5 | `POST /api/customers` | Create customer + login | ADMIN only | `{name, email, phone, username, password}` | `201 {id: CUS..., name, phone, email}` | INSERT CUSTOMER + USER_ACCOUNT (bcrypt hash) | Manager → `403`; duplicate user/email → `500` (Bug B1) | Yes |
| 6 | `GET /api/customers` | Search / profile | EMPLOYEE, MANAGER, CUSTOMER (scoped) | `?search=`, `?id=`, `?me=true` | Customer JSON; `400` if staff call without params; `403` other customer's id | SELECT CUSTOMER | IDOR → `403` (verified) | Yes |
| 7 | `POST /api/staff` | Create employee/manager | ADMIN only | `{name, username, password, role}` | `201 {id, name, role}` | INSERT STAFF_USER + USER_ACCOUNT | Role `ADMIN` in body → `400` (verified) | Yes |
| 8 | `POST /api/cards` | Request new card | EMPLOYEE only | `{customerId, creditLimit, issueDate, expiryDate}` | `201 {..., status: PENDING_APPROVAL}` | INSERT CREDIT_CARD | Limit `0` → `400`; unknown customer → `500` (B1) | Yes |
| 9 | `GET /api/cards` | Cards by status/customer/id | MANAGER, EMPLOYEE, CUSTOMER (scoped) | `?status=PENDING_APPROVAL`, `?customerId=`, `?id=` | Card JSON/list | SELECT CREDIT_CARD (+CUSTOMER) | Customer reading other's card → `403` | Yes |
| 10 | `PATCH /api/cards?id=` | Approve / block / close | MANAGER only | `{status, reason?}` | `200` updated card; `404` unknown id | UPDATE CREDIT_CARD + INSERT AUDIT_LOG (same txn) | Employee → `403`; invalid transition → `500` (B1) | Yes |
| 11 | `POST /api/transactions` | Record one transaction | EMPLOYEE only | `{cardId, merchantId, amount, transactionDate, transactionType}` | `201` transaction | BEGIN; SELECT card `FOR UPDATE`; check ACTIVE + amount + available credit; INSERT | Unknown card `404`; zero `400`; blocked card `400` with message; over-limit/negative/unknown merchant/bad type → `500` (B1) | Yes |
| 12 | `GET /api/transactions?cardId=` | Transaction history | CUSTOMER (own card only); EMPLOYEE `403` | Query param | JSON list | SELECT CARD_TRANSACTION | Other customer's card → `403` | Yes |
| 13 | `POST /api/transactions/import` | Bulk import `.xlsx/.csv` | EMPLOYEE only | Multipart file | `201` counts; `400` atomic rejection with per-row errors | BEGIN; per row SELECT card/merchant; INSERT each | **No credit-limit check (Bug B3)**; bad row → `400`, nothing inserted | Yes |
| 14 | `GET /api/billing?cardId=` / `?statementId=` | Statements (+ auto-generation) | MANAGER, EMPLOYEE, CUSTOMER-own | Query params | JSON statements; `400` bad id; `404` unknown; `403` other's | **Writes:** generate statements, mark overdue; then SELECT | Write-on-GET design flaw (B7) | Yes |
| 15 | `GET /api/billing/cron` | Daily job: statements + email reminders | `Authorization: Bearer CRON_SECRET` only | Header | `200 {generated, skipped, emailsFound, emailsSent}`; `401` no/wrong secret | Full billing generation + email query | Plain `!==` secret compare; email unconfigured → still `200` with zeros | Yes (401 and 200 both) |
| 16 | `POST /api/payments` | Record payment | EMPLOYEE only | `{statementId, amountPaid, paymentDate}` | `201` payment | BEGIN; SELECT statement `FOR UPDATE`; outstanding check; INSERT PAYMENT; UPDATE statement status | Zero/negative → `400`; overpayment → `500` (B1); customer → `403` | Yes |
| 17 | `POST /api/payments/import` | Bulk payment import | EMPLOYEE, MANAGER (per README) | Multipart file | `201` expected | INSERT PAYMENT rows | **Broken dates → `500` + DB error leak (Bug B2)** | Yes (failure reproduced) |
| 18 | `GET /api/risk-analysis` | Portfolio risk | MANAGER only | — | JSON rows: outstanding, utilization, risk tier | Aggregates over transactions/payments/statements | Employee/customer → `403` | Yes |
| 19 | `GET /api/merchants` | Merchant list | **Public (no auth check)** | — | JSON list | SELECT MERCHANT | Missing auth (B9) | Yes (HTTP `200` unauthenticated in earlier probe) |
| 20 | `GET /api/test-db` | Debug: DB time | **Public** | — | `{success:true, time}` | `SELECT NOW()` | Leftover debug endpoint (B9) | Yes |

Note: rows 19–20 are inside the 16 route files count because `auth` and `billing` each have extra files. Total route files: 16 (`accounts`, `auth/login`, `auth/logout`, `auth/me`, `billing`, `billing/cron`, `cards`, `customers`, `merchants`, `payments`, `payments/import`, `risk-analysis`, `staff`, `test-db`, `transactions`, `transactions/import`).

Authorization summary (verified): ADMIN provisioning routes reject non-admins; MANAGER-only routes reject employees/customers; EMPLOYEE-only write routes reject managers/customers where coded; CUSTOMER reads are scoped to own records (IDOR tests all `403`). No privilege-escalation path was found in the tested routes.

---

## 11. Database schema explanation

File: `database/schema.sql`. The audit applied it to an **empty** PostgreSQL database: it succeeded and created 9 tables. Running it a second time **fails** (`relation "customer" already exists`) — there is no `IF NOT EXISTS` and no migration system.

| Table | Purpose | Key points |
|---|---|---|
| `CUSTOMER` | Bank customers | PK `Customer_ID VARCHAR(10)` (app-generated `CUS` + 7 digits). `Email` UNIQUE. |
| `STAFF_USER` | Employees/managers | PK `Staff_ID VARCHAR(10)` (`EMP...`/`MGR...`). `Role` column. |
| `USER_ACCOUNT` | Login credentials for both | `Username` UNIQUE; bcrypt hash stored (never plain text — verified by design + code); FK to CUSTOMER or STAFF_USER; partial unique index `one_admin_only` allows only one ADMIN account. |
| `MERCHANT` | Vendor catalog | PK `Merchant_ID` identity. No seed data in schema — README tells the user to insert merchants by SQL. |
| `CREDIT_CARD` | Issued cards | PK `Card_ID` identity. FK → CUSTOMER. `Credit_Limit DECIMAL(12,2) CHECK > 0`. `Expiry_Date > Issue_Date`. `Status IN (PENDING_APPROVAL, ACTIVE, BLOCKED, CLOSED)`. **No card number column at all** — simulation only. |
| `CARD_TRANSACTION` | Ledger | FKs → CREDIT_CARD, MERCHANT. `Amount DECIMAL(12,2) CHECK > 0`. `Transaction_Type IN (PURCHASE, REFUND, REVERSAL)`. |
| `BILLING_STATEMENT` | 7-day invoices | FK → CREDIT_CARD. `Transaction_Amount >= 0`, `Amount_Paid >= 0`, `Amount_Paid <= Transaction_Amount` (DB-level guard — good). `Status IN (DUE, PARTIAL, PAID, OVERDUE)`. `UNIQUE(Card_ID, Billing_Start_Date, Billing_End_Date)` prevents duplicate periods (verified: zero duplicates after many generations). |
| `PAYMENT` | Payment receipts | FK → BILLING_STATEMENT. `Amount_Paid > 0`. `Payment_Status IN (SUCCESS, FAILED, PENDING)`; app always writes `SUCCESS` (manual recording). |
| `AUDIT_LOG` | Staff action trail | FKs → STAFF_USER, CREDIT_CARD. `Action`, optional `Reason`, timestamp default. Written only for card status changes. |

Indexes: primary keys, `customer_email_key`, `user_account_username_key`, FK helper indexes on `user_account`, partial unique `one_admin_only`, and the billing-period unique index.

Strengths: real foreign keys, CHECK constraints on money and statuses, unique billing period, DECIMAL money columns, parameterized queries everywhere (SQL injection login test → `401`).

Weaknesses:

- Not idempotent; no migrations folder; no seed file. Fresh setup = run SQL once by hand + insert merchants by hand + run `scripts/create-admin.js`.
- No `Created_At/Updated_At` on most tables; `AUDIT_LOG` has a timestamp, others rely on business dates only.
- Application-level floats waste the DECIMAL safety (Bug B4): the DB would reject `Amount_Paid > Transaction_Amount`, but the app fails earlier with the wrong error.
- `lib/db.ts` forces `timezone=Asia/Kolkata` for every connection, whatever the host region. Date handling near midnight can differ between local and deployed environments. (Audit test dates were chosen so weekly periods aligned with "today".)

Database initialization from scratch: **verified working** (clean apply on empty DB → tables created → admin bootstrap script printed `Admin account created successfully.` → full workflow ran). Re-running the schema is **verified failing**.

---

## 12. Financial logic verification results

All amounts below are from actually executed audit tests on the throw-away database. "Expected" is correct banking arithmetic.

| # | Test | Expected | Actual | Verdict |
|---|---|---|---|---|
| F1 | Buy 600, then buy exactly remaining 400 (limit 1000) | Both accepted; available becomes 0 | Both `201` | **PASS** |
| F2 | Buy 0.01 more at available = 0 | Rejected, `4xx` with "exceeds available credit" message | Rejected, but `500 {"error":"Failed to create transaction."}` — correct block, wrong status/message (B1) | Partial |
| F3 | Zero amount purchase | `400` | `400` | **PASS** |
| F4 | Negative amount −50 | `400` | `500` (service throw → catch-all) | Partial (blocked, wrong status) |
| F5 | Weekly statement: purchases 600 + 400 on 2026-12-06, card issued 2026-12-05 | Statement `2026-12-05 → 2026-12-11`, amount `1000.00`, due `2026-12-26` (+15 days) | Exactly that (`DUE`) | **PASS** |
| F6 | Partial payment 250 of 1000 | Accepted; statement `PARTIAL`, paid 250 | `201`; DB `PARTIAL`, `250.00` | **PASS** |
| F7 | Completing payment 750 | Accepted; statement `PAID`, paid 1000 | `201`; DB `PAID`, `1000.00` | **PASS** |
| F8 | Overpayment by 0.01 (1000.01 on 1000) | `400` "exceeds outstanding" | Blocked, but `500` with that message (B1) | Partial |
| F9 | Zero / negative payment | `400` | `400` with clear messages | **PASS** |
| F10 | Payment on already-PAID statement | `400` | Blocked, but `500` (B1) | Partial |
| F11 | **Float money:** purchases 0.10 + 0.20 → statement 0.30; pay 0.10 then 0.20 | Second payment accepted; statement `PAID` | Second payment **rejected** ("exceeds outstanding" because `0.3 − 0.1 = 0.19999...`); statement stuck `PARTIAL` at 0.10 | **FAIL (B4)** |
| F12 | Past-due statement: issued 2026-11-01, purchase 500 on 2026-11-02, due 2026-11-22 | After billing run: `OVERDUE` | `OVERDUE` with due date `2026-11-22` | **PASS** |
| F13 | Partial payment 100 on that OVERDUE 500 statement | Stays `OVERDUE`, paid 100 | Paid 100 in DB, but status flipped to `PARTIAL` | **FAIL (B5)** |
| F14 | Risk outstanding recomputation for every card (net txns − SUCCESS payments) vs `/api/risk-analysis` | Equal to the cent | Equal for all cards (e.g. card 1: `1210`; float residue visible as `400.20000000000005` in one API row — harmless display-wise, proves float use) | **PASS** (with float note) |
| F15 | Block card → new purchase | `400` "Card status is BLOCKED" | `400` with exactly that message | **PASS** |
| F16 | **Import bypass:** import purchase 100000 on limit-500 card | Rejected / capped at available credit | `201`; outstanding `100000.00` | **FAIL (B3)** |
| F17 | **Payment import** with Excel date 12/12/2026 | `201`, payment date stored `2026-12-12` | `500` invalid date `"2026 -12 -12 "` | **FAIL (B2)** |
| F18 | Refund 50 dated inside already-generated period, then re-read billing | Statement should reflect ledger (950) or explicitly version | Statement unchanged `1000.00`; ledger sum now differs | **FAIL (B6)** — design flaw |
| F19 | Duplicate billing periods after many GETs + cron | Zero duplicates | Zero duplicates (unique constraint works) | **PASS** |
| F20 | Statement amount = sum of period transactions (all cards) | Equal for every statement | One mismatch: statement `0.30` vs ledger `10.30` (import after generation, B6) | **FAIL (B6)** |

Credit-limit/available-credit formula in code (`lib/services/transaction.ts`): `available = Credit_Limit − (net transactions − SUCCESS payments)`, computed inside a transaction after `SELECT ... FOR UPDATE` on the card row. Correct for single transactions (F1/F2). The import path skips it (F16).

Rounding/precision summary: PostgreSQL columns are `DECIMAL(12,2)` (good), but every service converts to JavaScript float `Number(...)` and compares with `===` or raw subtraction (bad). F11 is the concrete failure. No rounding helper (e.g. round to 2 decimals / integer cents) exists anywhere.

Minimum amount due: **not implemented** (no column, no logic). EMI: **not implemented**. Interest/late fees: **not implemented**. Due-date handling: period end + 15 days, verified. Overdue marking runs inside billing generation (F12 pass), but payment-time status computation is broken (F13).

---

## 13. Security vulnerabilities

Positives first (verified): passwords stored as bcrypt hashes; all SQL parameterized (injection login test → `401`); JWT signed HS256 with `jose`, `httpOnly` cookie, 1-day expiry; tampered token → `401`; role checks reject wrong roles (`403`) on tested routes; customer IDOR tests (other customer's transactions/card/profile) → all `403`; no real card data exists in the system; secrets come from env vars, none hard-coded in the audited code paths.

Findings:

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| S1 | **High** | **Credit-limit bypass via transaction import** = unlimited simulated debt creation by any EMPLOYEE account. This is also a financial-integrity hole (B3). | F16: limit 500 → outstanding 100000 |
| S2 | **Medium** | Public debug endpoint `GET /api/test-db` leaks server/DB time without auth; proves debug code reached production. | Verified `200` unauthenticated |
| S3 | **Medium** | `GET /api/merchants` has no authentication check (code). Anonymous merchant enumeration. Low data sensitivity, but the pattern (no middleware, hand-checked routes) will repeat. | Code read + earlier unauthenticated `200` probe |
| S4 | **Medium** | No rate limiting or lockout on `POST /api/auth/login`. Unlimited online password guessing. No logging/alerting of failed logins was found. | Code read; no limiter middleware/package |
| S5 | **Medium** | Raw database error leaked to client in payment import: `500 {"error":"invalid input syntax for type date: \"2026 -12 -12 \""}`. Internal details (PostgreSQL wording, attempted value) exposed. Cron error path also returns `error.message`. | F17 |
| S6 | **Low** | No password policy: any non-empty password is accepted for customer/staff creation (no length/complexity check found in services). bcrypt cost is used, but weak passwords are allowed. | Code read (`bcrypt.hash` with no policy check) |
| S7 | **Low** | No server-side page protection (`middleware.ts` absent). API enforces auth (verified), but dashboard HTML shells load while logged out; protection depends on every route remembering its check (see S3). Visual behaviour `NOT VERIFIED`. | Code read |
| S8 | **Low** | JWT has no revocation/denylist: a stolen cookie stays valid until the 1-day expiry even after logout (logout only deletes the browser cookie). `secure` cookie flag is set only in production (correct), `sameSite: lax` (acceptable). | Code read (`lib/auth.ts`) |
| S9 | **Low** | Cron secret compared with plain `!==` (timing side channel is theoretical here; main risk is a weak/short `CRON_SECRET`, which nothing enforces). | Code read (`app/api/billing/cron/route.ts`) |
| S10 | **Low** | Session secret handling: `lib/auth.ts` encodes `process.env.SESSION_SECRET` at module load. If the env var is missing, `TextEncoder.encode(undefined)` does not throw a clear startup error — the app can run with a predictable/empty secret instead of failing fast. Not triggered in the audit (secret was set). | Code read |
| S11 | **Low** | Insecure logging: login page logs the full login response to the browser console; several routes `console.error` full error objects. No secret was printed in audit logs, but production log hygiene is weak. | Code read |
| S12 | **Info** | CORS: no CORS config in Next config; default same-origin behaviour. No `Access-Control-Allow-*` headers were set by the app. Acceptable for this architecture; noted because the audit was asked to check. | Code read |
| S13 | **Info** | XSS: React escapes rendered text by default; no `dangerouslySetInnerHTML` found in pages. Email HTML in `lib/services/email.ts` interpolates customer name into HTML — if a name contains HTML, it is not escaped there. Email path `NOT VERIFIED` (no Gmail env). | Code read |
| S14 | **Info** | Admin escalation: only one ADMIN account can exist (partial unique index) and staff creation rejects role `ADMIN` (`400`, verified). No escalation path found in tested routes. | Code + test |

No real credentials are printed in this report. Audit test accounts used dummy passwords in a throw-away local database; that database was part of a temporary PostgreSQL instance used only for this audit.

---

## 14. Test execution results

Commands actually run by the auditor (results are real outputs, not expectations):

| Check | Command / method | Result |
|---|---|---|
| Install | `npm install` | **PASS** (exit 0). Warnings: install scripts for `bcrypt`/`unrs-resolver` blocked by sandbox policy, but `require('bcrypt')` was verified working afterwards. |
| Production build | `npm run build` | **PASS**. All 28 routes compiled (16 API dynamic routes + pages). |
| TypeScript (standalone) | `npx tsc --noEmit` | **FAIL** — 1 error: `app/layout.tsx(20,50): error TS2304: Cannot find name 'LayoutProps'.` The build passes because Next generates route types; plain `tsc` without generated types does not. |
| Lint | `npm run lint` | **FAIL** — 16 problems (10 errors, 6 warnings): `react-hooks/set-state-in-effect` (x2 pages), `react/no-unescaped-entities` (x4), "cannot access variable before declaration" (x1), `require()` imports in `scripts/create-admin.js` (x3), unused `StatusBadge` import, `window.location.href` navigation warnings (x4), missing hook dependency. |
| DB init from scratch | Apply `database/schema.sql` to empty PostgreSQL 17 DB | **PASS** (9 tables). Re-run: **FAIL** — `relation "customer" already exists` (not idempotent, no migrations). |
| Admin bootstrap | `node scripts/create-admin.js` with env vars | **PASS** — `Admin account created successfully.` |
| Server boot + smoke | `next start` on :3100; `GET /` → `307 /login`; `GET /login` → `200`; unauthenticated `/api/auth/me` → `401`; `/api/test-db` → `200` public | **PASS** (server runs; public endpoints are finding S2/S3) |
| Audit API suite 1 (broad workflow/RBAC/IDOR/import/cron) | Custom Node script vs running server + direct DB checks | **49 PASS / 22 FAIL checks executed**. Of the 22 failures: 13 are real product bugs (B1–B6 class), 9 were harness artifacts (unlabelled 10.00 probe purchase shifting expected available credit 8800→8790, wrong-period statement lookup, "≥5 audit rows" threshold where exactly 4 were correct, last-payment date check after a failed import, `db.close()` typo at the very end). Harness artifacts are listed in Section 9 so they are not counted against the product. |
| Audit API suite 2 (clean financial probes, fresh DB) | Custom Node script, exact-boundary purchases, payment lifecycle, 0.10+0.20 float case, refund-after-statement | **12 PASS / 3 FAIL**. Failures: overpayment returns `500` instead of `400`; payment on PAID statement returns `500` instead of `400`; 0.10+0.20 float case cannot close a 0.30 statement (B4). |
| Repository test suites | `npm test` / unit / e2e in repo | **NOT AVAILABLE** — no test script, no test framework, no test files exist in the repository. Nothing was invented to fill this gap. |
| Browser/UI test | Manual browser run | **NOT VERIFIED** — no browser automation was performed. Page HTML returned `200`; all behaviour claims in this report are API-level or code-read, and are labelled as such. |
| Email delivery | Cron with Gmail SMTP | **NOT VERIFIED** — no Gmail credentials available. Cron without env vars returned `200` with `emailsFound: 0, emailsSent: 0`. |

---

## 15. Build and runtime status

- **Build: PASS.** `npm run build` completes and produces all routes. Caveat: standalone `npx tsc --noEmit` fails on `LayoutProps` in `app/layout.tsx` (Section 14).
- **Runtime: RUNS.** The production server boots, serves `/login`, enforces auth, and executes the full workflow against PostgreSQL. No crashes were observed during the audit suites, including on malformed JSON (returned `500`, server stayed up) and bad imports.
- **Lint: FAIL** (16 problems). Not a runtime blocker, but the repo does not pass its own lint script.
- **Database: WORKS from scratch once.** `schema.sql` applies cleanly to an empty database; a second run fails. There is no migration tool.
- **Cron: RUNS** with the correct bearer secret (`200`); `401` without. Email sending beyond that is `NOT VERIFIED`.
- Servers used for the audit (Next.js on :3100, throw-away PostgreSQL on :55432 in the system temp folder) were stopped after testing. No `.env.local` was created inside the project; env vars were passed on the command line.

Runtime status in one line: **the app builds and runs, and the main workflow works; correctness defects are in money handling, import paths, and error mapping — not in startup.**

---

## 16. Exact steps required to run the project

These are the README steps, corrected with audit findings. Steps 3 and 5 contain traps the README does not warn about.

Prerequisites: Node.js 20 or later, npm, a PostgreSQL database (local PostgreSQL or a Neon cloud database).

```bash
# 1. Install dependencies
cd credit-card-management-system-main
npm install

# 2. Create .env.local in the project root
DATABASE_URL=postgresql://username:password@your-host/db?sslmode=require
ADMIN_USERNAME=admin
ADMIN_PASSWORD=<choose-a-strong-password>
SESSION_SECRET=<random-string-minimum-32-characters>
CRON_SECRET=<random-secret-for-the-cron-endpoint>
# Optional (email reminders; NOT VERIFIED in this audit):
# GMAIL_USER=your_email@gmail.com
# GMAIL_APP_PASSWORD=your_16_digit_app_password

# 3. Create the database tables (ONCE — running this twice fails)
psql "$DATABASE_URL" -f database/schema.sql

# 4. Create the first ADMIN account
node scripts/create-admin.js
# Expected output: Admin account created successfully.

# 5. Seed merchants manually (no UI exists for this)
psql "$DATABASE_URL" -c "INSERT INTO MERCHANT (Merchant_Name, Category) VALUES
  ('Amazon','E-Commerce'),('Apple Store','Electronics'),('Uber','Transportation'),
  ('Starbucks','Dining'),('Airlines','Travel');"

# 6. Run the app
npm run build
npm start          # production, http://localhost:3000
# or: npm run dev  # development
```

Then: log in as the admin → create staff (`EMPLOYEE`/`MANAGER`) and customers → employee requests a card → manager approves it → employee records transactions/payments (single-entry forms work; **info: payment Excel import is broken (B2) and transaction import ignores credit limits (B3)**).

Audit-verified equivalent: the auditor ran a local PostgreSQL 17 instance with the same `schema.sql`, passed `DATABASE_URL`, `SESSION_SECRET` (32+ chars), and `CRON_SECRET` as environment variables, ran `next start -p 3100`, and completed the full workflow through the API.

---

## 17. Interview questions based on the actual code

Questions an interviewer can ask from this exact codebase, with the honest answer the code supports:

1. **How is authentication implemented?** — `jose` HS256 JWT in an `httpOnly` cookie (`lib/auth.ts`), 1-day expiry, bcrypt password verification. No refresh token, no revocation list.
2. **Where is authorization enforced, and what is the risk?** — Per-route `getSession()` + role checks in every API handler; there is no middleware. Risk shown by `/api/merchants` (no check) and `/api/test-db` (public).
3. **How do you prevent overspending the credit limit?** — `createTransaction` locks the card row `SELECT ... FOR UPDATE`, computes outstanding = net transactions − SUCCESS payments, compares with available credit. Race-safe for single entries.
4. **Does the Excel import have the same protection?** — No. Import checks only card status + merchant existence. Verified bypass: 100,000 imported on a 500-limit card. (Interviewer gold: this is the project's biggest flaw.)
5. **How are billing periods calculated?** — 7-day windows anchored to `Issue_Date`; due date = end + 15 days; empty periods skipped; unique constraint prevents duplicates; generation is triggered lazily by `GET /api/billing` and by the daily cron.
6. **What happens if a transaction arrives after its statement was generated?** — Nothing. Statements are immutable snapshots; amounts drift from the ledger. Verified with a refund and an import.
7. **How do you handle money precision?** — Honestly: badly. DB columns are `DECIMAL(12,2)`, but services use JS `Number()` and `===`. 0.10 + 0.20 cannot pay a 0.30 statement (verified). Correct fix: integer cents or decimal arithmetic + rounding.
8. **Why did a partial payment change an OVERDUE statement to PARTIAL?** — `payment.ts` reads `statement.due_date` without selecting `Due_Date`; Invalid Date makes the overdue branch dead code.
9. **How is the daily cron secured?** — `GET /api/billing/cron` requires `Authorization: Bearer $CRON_SECRET`; Vercel Cron schedule in `vercel.json` (`30 18 * * *`). Plain string compare; no timing-safe compare.
10. **How does risk analysis work?** — Deterministic rules in `lib/services/riskAnalysis.ts`: outstanding, utilization %, payment ratio, overdue/partial rates → HIGH/MEDIUM/LOW. Not ML. Audit recomputed outstanding from SQL and matched.
11. **How are IDs generated for customers/staff?** — `CUS/EMP/MGR` + random 7 digits, check-then-insert loop with `Math.random()`. Works at low volume; race-prone under concurrency; does not use the transaction client.
12. **What does the audit log cover?** — Only card status changes, written in the same DB transaction with an optional reason (`lib/services/audit.ts`). Payments, imports, and account creation are not audit-logged.
13. **How would you fix the HTTP 500 problem?** — Introduce typed domain errors in services and map them in routes: unique violation → `409`, FK violation → `400/404`, business rules → `400/422`. Today almost every business error is `500` (verified list in Section 9).
14. **Why is `GET /api/billing` slow/problematic?** — It generates statements and updates overdue flags on every read. Generation belongs in the cron/job only; GET should be read-only.
15. **What is missing for a "real" credit card product?** — Self-registration and password reset, card unblock/reject, minimum-amount-due + interest/fees, EMI, payment gateway, merchant admin UI, migrations/seeds, tests, rate limiting, middleware auth.
16. **How would you test this project?** — There are zero repo tests. Sensible plan: unit tests for money/billing math (integer cents), API integration tests with a test DB (the audit suites are a starting point), RBAC/IDOR matrix tests, import boundary tests, and a lint/typecheck gate in CI (`tsc` currently fails standalone).

---

## 18. Overall completion percentage and calculation methodology

Methodology: 10 equally weighted areas × 10 points. Points were awarded only for behaviour verified by execution in this audit (API-level), or by code reading where labelled. Visual UI quality could not earn full marks because it is `NOT VERIFIED`. Known verified bugs reduce the area score.

| Area | Score /10 | Reason |
|---|---|---|
| Frontend UI (pages, forms, navigation) | 6 | All role pages/forms exist and call real APIs; rendering/responsiveness `NOT VERIFIED`; trailing-space href; no registration/settings/profile pages; default metadata. |
| Authentication & session security | 7 | bcrypt + JWT cookie verified; tampered/injection tests pass. Minus: no rate limiting, no password policy, no revocation, missing env-secret fail-fast. |
| Admin provisioning (customers/staff) | 9 | Create/list/roles verified. Minus: duplicate errors return `500`; `Math.random` ID generation. |
| Card lifecycle | 6 | Request → approve → block → close verified with audit rows. Minus: no unblock, no reject, invalid-transition `500`. |
| Transactions (single entry) | 8 | Limit enforcement with row lock verified at exact boundary. Minus: error mapping `500`s. |
| Transaction Excel import | 4 | Works and is atomic for valid files, but **bypasses credit limits** (B3). |
| Billing statements | 6 | Weekly periods, due dates, overdue marking, no duplicates verified. Minus: immutable snapshot drift (B6), write-on-GET (B7). |
| Payments | 4 | Round-amount flows verified. Minus: float bug blocks 0.10+0.20 (B4), overdue→PARTIAL bug (B5), overpayment `500`. |
| Payment Excel import | 1 | Endpoint exists; every real Excel date tested failed with `500` (B2). |
| Risk analysis + audit log + cron/email | 6 | Outstanding math verified exact; audit rows verified; cron auth verified. Email `NOT VERIFIED`; audit covers status changes only. |
| **Total** | **57 / 100** | Sum = 6+7+9+6+8+4+6+4+1+6 = 57 |

**Overall completion: 57%** by this methodology. (Quality gates — no tests, failing lint, failing standalone `tsc` — are counted inside the area scores rather than double-counted; if interviewers weight "production readiness" separately, the honest statement is: functional demo, not production-ready.)

---

## FINAL VERDICT

# FUNCTIONAL BUT NEEDS IMPROVEMENTS

Justification: the application builds, runs, and the complete core workflow (provisioning → card approval → transactions → weekly billing → payments → risk view → block) was verified end to end against a real PostgreSQL database. It is not "COMPLETE AND VERIFIED" because verified financial bugs exist (B3 import bypass, B4 float money, B5 overdue status, B2 broken payment import) and error handling is wrong on most write paths. It is not "PARTIALLY COMPLETE" in the sense of missing core screens — every promised screen and endpoint in the README exists and works at least partially. It is definitely not "NOT FUNCTIONAL".

### Critical issues (P0/P1)

- **P0 — B3:** Transaction Excel import bypasses credit limits (verified: 100,000 on a 500-limit card). Fix before any demo with real-looking data.
- **P0 — B2:** Payment Excel import is broken for spreadsheet dates and leaks raw PostgreSQL errors. The feature as shipped does not work.
- **P1 — B4:** Float money arithmetic. A 0.30 statement can never be fully paid (0.10 + 0.20). Fix with integer cents/decimal + rounding everywhere money is compared.
- **P1 — B4/B5 helpers:** Statement status logic in payments is wrong (dead overdue branch due to unselected `due_date`; `===` float compare for PAID).
- **P1 — B1:** Business-rule and constraint errors return HTTP `500` (duplicates, unknown customer/merchant, invalid transition, over-limit, negative amounts). Clients and interviewers will see "server error" for normal user mistakes.
- **P1 — S1/S2/S3:** Import bypass as a security issue; public `/api/test-db`; unauthenticated `/api/merchants`; no login rate limiting (S4).

### Major issues (P2)

- B6: Statements are immutable snapshots; late transactions/imports/refunds silently desync statement totals from the ledger; current-period statements are generated mid-period.
- B7: `GET /api/billing` writes to the DB on every read.
- B8: No card unblock and no application rejection (one-way lifecycle; UI text promises unblock).
- No password reset/change, no self-registration, no profile settings.
- `schema.sql` is not idempotent; no migrations; merchants require manual SQL seeding.
- Random ID generation is race-prone (`Math.random` check-then-insert outside the transaction).
- `npm run lint` fails (10 errors); standalone `tsc --noEmit` fails (`LayoutProps`).
- Email reminders `NOT VERIFIED`; cron reports success with zero emails when Gmail is unconfigured.

### Minor issues (P3)

- Trailing space in customer card link href; login response logged to browser console.
- Default `Create Next App` metadata; dead `test-date.js`; unused `StatusBadge` import in Topbar; default `public/*.svg` placeholders.
- Customer search matches ID only despite UI text implying name search (code-read).
- Hard-coded `Asia/Kolkata` DB session timezone.
- Float residue visible in risk API output (`400.20000000000005`).
- Cron secret uses plain `!==`; JWT cannot be revoked before expiry.
- No automated tests in the repository at all.

### Features that must be fixed before adding this project to a resume

1. **Fix the import credit-limit bypass (B3/S1)** — and be able to explain the fix (`FOR UPDATE` lock + available-credit check inside the import transaction, accumulating per card across rows).
2. **Fix money handling (B4)** — integer cents or a decimal helper; remove `===` on floats; add the 0.10 + 0.20 regression test.
3. **Fix payment import dates (B2)** — correct `normalizeDate()` output format (`YYYY-MM-DD`, no spaces) and stop leaking DB errors (map to `400` with row errors like the transaction import does).
4. **Fix statement status bugs (B5)** — select `Due_Date` in the payment service and compare amounts in cents.
5. **Fix error mapping (B1)** — typed errors → `400/404/409`; never `500` for user mistakes; no raw DB messages to clients.
6. **Remove `/api/test-db`, add auth to `/api/merchants`, add login rate limiting** (S2–S4) — small changes, big interview signal.
7. **Decide on statement immutability (B6/B7)** — either regenerate/update unfinalized statements or clearly "finalize" periods at period end; remove writes from GET billing (rely on cron + explicit generation).
8. **Add card unblock + reject transitions (B8)** or remove the misleading UI text.
9. **Make quality gates pass**: `npm run lint` clean, `npx tsc --noEmit` clean, and add at least a small automated test suite (money math, billing generation, RBAC/IDOR, import boundaries) — the audit scripts used here are a ready-made starting point.
10. **Verify email end to end** with real Gmail test credentials before claiming "email reminders" on a resume; until then, say "cron-triggered reminder job (SMTP wiring present, delivery not verified)".

Resume-safe claim today: *"Built a full-stack simulated credit-card management system (Next.js 16, PostgreSQL, JWT/bcrypt auth, weekly billing engine, rule-based risk analysis, Excel imports, Vercel Cron) with role-based dashboards for admin/employee/manager/customer; end-to-end API-tested against PostgreSQL."* Do not claim EMI, minimum-due, payment-gateway, ML risk scoring, or production readiness — none of those exist or were verified.

---

*End of report. Audit evidence: build output, lint output, `tsc` output, two executed API audit suites (49/71 and 12/15 checks, with harness artifacts separated in Section 9), direct database recomputations, and full source read of routes, services, schema, and pages. Nothing in this report is based on file existence alone.*
