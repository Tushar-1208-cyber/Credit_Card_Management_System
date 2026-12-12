# Credit Card Management System — Fix Report

Date: 2026-12-12 (machine date). All data used in tests is simulated.

> Update (second review): two more bugs were found and fixed. Bug 1:
> rejected imports returned 422 with an open database transaction (no
> ROLLBACK), leaving held locks and a dirty pooled connection. Bug 2:
> billing refresh could try to write Amount_Paid > Transaction_Amount
> after a late refund, violating the schema CHECK and failing the whole
> cron run. Both fixes are described in Section 8. The regression suite
> now has **70 tests** (was 49) and all 70 pass; build, TypeScript, and
> lint also pass. This project is **not claimed production-ready**.

## 1. Before / after summary

| Bug | Before (reproduced live) | After (regression tests) |
|---|---|---|
| B1 import bypass | Import of 100000 on a 500-limit card returned 201; outstanding became 100000.00 | Same import style returns 422, nothing inserted |
| B2 payment import date | 500 `invalid input syntax for type date: "2026 -12 -12 "` | `12/12/2026` import returns 201; invalid date returns row-level 400 with no DB text |
| B3 money precision | 0.10 paid, then 0.20 rejected with 500 "exceeds outstanding"; statement stuck PARTIAL at 0.10 | 0.10 + 0.20 = 0.30 statement paid by 0.10 + 0.20 → PAID; overpayment → 422 |
| B4 overdue flip | OVERDUE statement became PARTIAL after a partial payment | Stays OVERDUE after partial payment; PAID after full payment |
| Billing drift | Refund after generation left statement at 1000; incomplete period billed by GET | Late refund resyncs amount (1000 → 800); incomplete period not billed; GET read-only |
| Error codes | Over-limit, duplicates, invalid transitions → 500 | 400/404/409/422 as appropriate; no raw DB errors to clients |
| Security | `/api/test-db` public 200; `/api/merchants` unauthenticated 200 | test-db removed (404); merchants requires session (401/200) |
| Card lifecycle | `ACTIVE -> CLOSED` → 500; no reject, no unblock | Reject (reason required) and unblock work; invalid transition → 422; audit-logged |
| Rejected import leaves open transaction (Bug 1) | Over-limit import returned 422 from inside BEGIN; client released with open transaction and held row locks | ROLLBACK runs before the 422 response; 0 rows inserted; locks released; later requests work |
| Late refund below paid amount (Bug 2) | Cron refresh could write 700 net with 900 paid, violating `CHECK (Amount_Paid <= Transaction_Amount)` and failing the run | Paid money above the net becomes `Credit_Balance`; payment rows never change; cron succeeds in all four scenarios |

## 2. Root causes and fixes

### B1 — Transaction Excel import bypassed the credit limit
- Root cause: the import loop checked only card status and merchant existence. It never checked available credit, and it did not lock card rows.
- Fix (`app/api/transactions/import/route.ts`): lock each involved card row with `SELECT ... FOR UPDATE` in Card_ID order (deadlock-safe), accumulate each card's net effect across all rows of the file in integer cents, then apply the same available-credit rule as single transaction creation (`lib/services/transaction.ts`, `getOutstandingCents`). Any failure rolls back the whole import. Over-limit → 422 with a row-level message in money display format.
- Also: single transaction creation now locks the card row `FOR UPDATE` while checking, so concurrent purchases/imports cannot both pass the check.

### B2 — Payment Excel import produced malformed dates
- Root cause: `normalizeDate()` built strings like `` `${y} -${m} -${d} ` `` (spaces around separators) for both Excel serial numbers and `DD/MM/YYYY` strings, and the catch block returned the raw PostgreSQL message with 500.
- Fix: new shared `lib/excelDate.ts` (`normalizeExcelDate`) returns clean `YYYY-MM-DD` or `null`. It supports Excel serial numbers, `DD/MM/YYYY`, `DD-MM-YYYY`, and `YYYY-MM-DD`, and rejects impossible calendar dates (e.g. 31/02/2026). The payment import now returns row-level 400 errors, validates accumulated amounts per statement in cents under `FOR UPDATE` locks, and never sends raw database text to the client (generic 500 message; details logged server-side only).

### B3 — Floating-point money math
- Root cause: amounts were JavaScript `number`s in comparisons, so 0.10 + 0.20 did not equal 0.30 and exact payments were rejected or left statements PARTIAL.
- Fix: new `lib/money.ts`. All financial comparisons and accumulation run in integer cents (`toCents`, `toCentsOrThrow`, `fromCents`, `centsToNumber`). Database values stay `DECIMAL(12,2)` strings and are converted once at the boundary. JSON display values remain numbers so the existing frontend contract is unchanged. Applied in `transaction.ts`, `payment.ts`, `billing.ts`, both import routes, `riskAnalysis.ts`, and statement/card mapping.

### B4 — Overdue status lost after partial payment
- Root cause: `payment.ts` did not select `Due_Date`, so the overdue check always saw `undefined` and reset OVERDUE statements to PARTIAL.
- Fix: `Due_Date` is selected and locked with the statement row. Shared rule `statementStatusAfterPayment`: fully covered → PAID; past due with balance left → OVERDUE; otherwise PARTIAL/DUE. The same rule is used by single payments, payment imports, and billing refresh.

### Billing correctness
- Strategy (implemented in `lib/services/billing.ts`, documented in code): billing starts at a card's Issue_Date, periods are exactly 7 days, and only completed periods are finalized (period end is today or earlier). The still-running period gets no statement yet. Existing statements are refreshed from the ledger, so late refunds/transactions inside a billed period resync the amount while recorded payments are kept (refunds can only settle a statement, never under-pay it).
- `GET /api/billing` is now read-only. Generation and overdue marking run only in the cron job (`GET /api/billing/cron`, secret-checked with a timing-safe comparison).

### API error handling
- New `lib/errors.ts`: `AppError` with `ValidationError` (400), `BusinessError` (422), `NotFoundError` (404), `ConflictError` (409), `mapPgError` (unique violation → 409; foreign-key/check/invalid-input → 400), and `errorResponse` (generic 500 message; no database text to clients).
- All routes use it. Duplicates (username/email) → 409, missing card/statement/customer → 404, over-limit/overpayment/invalid transition/missing reject reason → 422 or 400. Business failures no longer return 500.

### Security
- Deleted `app/api/test-db/route.ts` (now 404).
- `GET /api/merchants` now requires a session.
- Login rate limiting: new `lib/rateLimit.ts` (5 failures / 15 minutes per username+IP → 429 with `Retry-After`).
- Startup validation: `lib/env.ts` (`assertRequiredEnv`) requires `DATABASE_URL`, `SESSION_SECRET` ≥ 32 characters, and `CRON_SECRET` in production; called from `lib/auth.ts` and `instrumentation.ts`.
- Removed sensitive console logging (login page response log, raw error objects in routes). Server logs now carry short generic messages only.
- Customer isolation verified: billing/customers/cards endpoints check ownership; a second customer receives 403 while the owner receives 200.

### Card lifecycle
- `PENDING_APPROVAL -> ACTIVE` (approve), `PENDING_APPROVAL -> REJECTED` (reason required), `ACTIVE -> BLOCKED`, `BLOCKED -> ACTIVE` (unblock), `BLOCKED -> CLOSED`. `REJECTED` and `CLOSED` are terminal.
- Schema: `'REJECTED'` added to the status CHECK in `database/schema.sql` plus migration `database/migrations/001_add_rejected_card_status.sql`; `CardStatus` type updated; `StatusBadge` handles the new value.
- Manager UI (`app/manager/cards/[cardId]/page.tsx`): Reject and Unblock buttons and dialogs; reason text is sent for rejection.
- Invalid transitions return 422; unknown status values return 400. Every status change writes an audit-log row.

### Code quality
- `app/layout.tsx`: default metadata replaced ("Credit Card Management System"); the standalone `LayoutProps` TypeScript error is fixed (`{ children: React.ReactNode }`).
- Trailing-space card URL on the customer page fixed.
- Lint: 0 errors, 0 warnings (was 16 problems). Fixed setState-in-effect search boxes (empty query now renders directly), unescaped quotes → `&quot;`, unused `StatusBadge` import in Topbar, `window.location.href` → `router.push` on the login page, and CommonJS seed-script directives.
- Dead code removed: `test-date.js`, an unused import block in the Topbar, a redundant re-export in `customer.ts`.
- Schema repeatability: `CREATE TABLE/INDEX IF NOT EXISTS` in `schema.sql`; `scripts/init-db.js` applies the schema and migrations in order and was run twice in a row successfully.
- Seed instructions added to README; `scripts/seed-demo.js` creates simulated demo users only.

## 3. Files changed

New:
- `database/migrations/002_add_statement_credit_balance.sql` (see Section 8)
- `lib/money.ts`, `lib/errors.ts`, `lib/env.ts`, `lib/rateLimit.ts`, `lib/excelDate.ts`
- `instrumentation.ts`
- `database/migrations/001_add_rejected_card_status.sql`
- `scripts/init-db.js`, `scripts/seed-demo.js`
- `tests/regression.test.js`
- `CREDIT_CARD_PROJECT_FIX_REPORT.md` (this file)

Changed:
- `lib/services/transaction.ts`, `payment.ts`, `card.ts`, `billing.ts`, `customer.ts`, `staff.ts`, `riskAnalysis.ts`
- `lib/auth.ts`, `lib/types.ts`, `lib/api.ts`
- `app/api/transactions/import/route.ts`, `app/api/payments/import/route.ts`
- `app/api/billing/route.ts`, `app/api/billing/cron/route.ts`
- `lib/services/payment.ts`, `lib/types.ts` (see Section 8)
- `tests/regression.test.js` (21 new checks: Bug 1 and Bug 2, see Section 8)
- `app/api/auth/login/route.ts`, `app/api/auth/logout/route.ts`, `app/api/auth/me/route.ts`
- `app/api/customers/route.ts`, `app/api/staff/route.ts`, `app/api/cards/route.ts`, `app/api/transactions/route.ts`, `app/api/payments/route.ts`
- `app/api/accounts/route.ts`, `app/api/risk-analysis/route.ts`, `app/api/merchants/route.ts`
- `app/layout.tsx`, `app/login/page.tsx`, `app/customer/page.tsx`, `app/customer/cards/[cardId]/page.tsx`
- `app/manager/page.tsx`, `app/manager/cards/[cardId]/page.tsx`, `app/employee/page.tsx`, `app/employee/payments/new/page.tsx`, `app/employee/transactions/new/page.tsx`
- `components/Topbar.tsx`, `components/StatusBadge.tsx`
- `database/schema.sql`, `scripts/create-admin.js`, `README.md`, `package.json` (test script)

Deleted:
- `app/api/test-db/route.ts`, `test-date.js`

## 4. Tests executed

Command: `npm test` (added to `package.json`), against a real PostgreSQL database and the production build, simulated data only.

Result: **70 passed, 0 failed.** The first 49 checks are the audit-scope
tests listed below. The 21 new checks cover Bug 1 and Bug 2 (Section 8):
- Bug 1: over-limit transaction import → 422, 0 rows inserted, card lock
  released (separate-connection lock probe), later purchase works;
  overpayment payment import → 422, 0 payments inserted, later payment works.
- Bug 2: late refund after no payment (700/0/0), after partial payment
  (700, paid 400 applied, credit 0, history kept), after full payment
  (700, applied 700, credit 300, totalPaid 1000, PAID, payment row
  unchanged), refund below paid amount (1000 paid 900, refund 300 →
  700 net, 700 applied, credit 200, totalPaid 900, PAID, constraint
  holds, history kept); cron returns 200 in every scenario.

Coverage of the original 49:
- Auth: login ok/401/400, admin login.
- Security: login rate limiting (429), `/api/test-db` 404, merchants 401 without session and 200 with, cron secret 401s.
- B1: accumulated multi-row import over limit → 422, nothing inserted; in-limit import → 201.
- Concurrency: 6 parallel purchases of 300 on a 1000 limit → exactly 3 succeed, outstanding ≤ limit.
- B3: 0.10 + 0.20 − 0.05 = 0.25; overpayment → 422; exact payment → PAID; 0.10 + 0.20 = 0.30 paid in two payments → PAID.
- B4: partial payment keeps OVERDUE; full payment → PAID.
- B2: `DD/MM/YYYY` payment import → 201; `31/02/2026` → row-level 400 with no database text; overpaying import → 422; failed imports insert nothing.
- Billing: GET read-only; incomplete current period not billed; completed period billed once; late refund resyncs 1000 → 800; no duplicate statements.
- Errors: duplicate username/email → 409; missing card → 404; negative credit limit → 400; missing-card transaction → 404; employee creating customers → 403.
- IDOR/roles: other customer reads billing → 403; owner → 200; customer creating a transaction → 403; unauthenticated billing → 401.
- Lifecycle: reject without reason → 400; reject with reason → REJECTED and audit-logged; block → unblock works; `ACTIVE -> CLOSED` → 422; unknown status → 400.

Before/after: the old reproduction script confirmed every critical bug on the pre-fix code (Section 1). After the fixes, the same scenarios return the correct results above, and all 70 regression tests pass on a clean database reset.

Other checks:
- `npm run build` — PASS (28 routes; `/api/test-db` no longer listed).
- `npx tsc --noEmit` — PASS (exit 0; the standalone `LayoutProps` error is fixed).
- `npm run lint` — PASS (0 errors, 0 warnings; was 16 problems).
- `node scripts/init-db.js` run twice in a row — PASS (schema is repeatable).
- UI visual behaviour — NOT VERIFIED in a browser (no browser check was run). Server-rendered pages load; the changed screens are the manager card page (new Reject/Unblock buttons/dialogs) and the login page (router navigation).

## 5. Git commits and push status

The GIT RULE (one file = one commit = one push) **could not be executed**: this workspace has no `.git` repository and no GitHub remote (`git status` → "fatal: not a git repository"). No commit hashes exist and nothing was pushed. If you provide the repository (or initialise one here), each changed file above can be committed and pushed one at a time in the order listed. Until then, all changes exist only in the working tree.

## 6. Remaining known issues

- Email delivery still NOT VERIFIED (no Gmail credentials in this environment). The cron job still reports email counts.
- Credit from a late refund is stored on the refunded statement (`Credit_Balance`) but is NOT yet applied automatically to the next statement. A later feature should carry it forward; until then it stays visible on the statement and the next period must be paid normally. See Section 8.
- Login rate limiting is in-memory per server process; a multi-instance deployment should move it to a shared store.
- Statement amounts are refreshed by the cron job; between cron runs, a late refund inside an already-billed period is reflected only after the next run.
- Billing emails/risk thresholds were not changed beyond cents conversion.
- UI visual behaviour NOT VERIFIED in a browser (see Section 4).

## 7. Final assessment

All critical financial bugs (B1–B4), billing correctness, API error handling, the listed security items, card lifecycle (reject + unblock), code-quality items, and the two second-review bugs (open import transactions, late-refund constraint failure; Section 8) are fixed and covered by passing regression tests (70 passed, 0 failed). Build, lint, and TypeScript all pass. The project is **functionally complete for the audit scope**, subject to: (1) no git history/pushes because no repository exists in this workspace, (2) email delivery unverified without credentials, (3) browser UI behaviour not visually verified, and (4) refund credit not yet auto-applied to later statements (Section 8). **Not production-ready.**

## 8. Second review — Bug 1 and Bug 2

### Bug 1 — Open database transactions on rejected imports
- Root cause: in `app/api/transactions/import/route.ts` and
  `app/api/payments/import/route.ts`, the over-limit / overpayment paths
  returned a 422 response directly from inside `BEGIN`. The `finally`
  block released the client with the transaction still open and the
  `FOR UPDATE` row locks still held, so the pooled connection went back
  dirty and other work on that card/statement blocked.
- Fix (both routes, same pattern):
  1. A `transactionOpen` flag is set after `BEGIN` and cleared after
     `COMMIT` or `ROLLBACK`.
  2. The over-limit and overpayment paths now run `ROLLBACK` and clear
     the flag BEFORE returning the 422 response. No response is sent
     from inside an active transaction.
  3. The `catch` block rolls back only while the flag is still true, in
     its own `try/catch`, so it never rolls back after a successful
     `COMMIT` and never masks the original error.
  4. `finally` releases the client normally only when no transaction is
     open; if a rollback failed (broken connection, locks may remain)
     it calls `client.release(true)` to destroy the client instead of
     returning it to the pool.
- Tests (executed): over-limit transaction import → 422, 0
  `CARD_TRANSACTION` rows, a separate-connection `SELECT ... FOR UPDATE`
  probe on the same card succeeds immediately (locks released), and a
  later purchase on that card returns 201. Overpayment payment import →
  422, 0 new `PAYMENT` rows, and a later payment on that statement
  returns 201.

### Bug 2 — Billing refresh fails when late refunds exceed the unpaid balance
- Root cause: `refreshStatementAmount()` in `lib/services/billing.ts`
  kept the old `Amount_Paid` even when a late refund reduced the net
  `Transaction_Amount` below it. The schema enforces
  `CHECK (Amount_Paid <= Transaction_Amount)`, so the update failed,
  the cron transaction rolled back, and one statement blocked billing
  for every card.
- Policy (documented here and in code): `PAYMENT` rows are real receipts.
  A refund never modifies, deletes, or renames them. `Total_Paid` is
  always their true sum. `Amount_Paid` counts only payments applied to
  that statement and is capped at the net amount. Money paid above the
  net amount is **credit for future periods**, stored in the new
  `Credit_Balance` column on the same statement (it is never a negative
  debt and never silently dropped). Status is PAID because the true
  paid total covers the reduced net amount. Example (reported case):
  1000 billed, 900 paid, refund 300 → net 700, applied 700, credit 200,
  totalPaid 900, status PAID, payment history still shows 900.
- Schema: `database/schema.sql` adds `Credit_Balance` and `Total_Paid`
  with checks `Amount_Paid + Credit_Balance = Total_Paid` and
  `Credit_Balance = GREATEST(Total_Paid - Transaction_Amount, 0)`.
  Migration `database/migrations/002_add_statement_credit_balance.sql`
  adds the columns to existing databases, backfills `Total_Paid` from
  real `SUCCESS` payments, caps legacy `Amount_Paid`, and adds the same
  checks. It is safe to run twice; `scripts/init-db.js` applies it.
- Service: `refreshStatementAmount()` derives applied = min(totalPaid,
  net) and credit = totalPaid − applied, and skips the update when
  nothing changed. `createPayment()` and the payment import keep
  `Total_Paid` in sync and recompute the applied/credit split. The cron
  job also normalises any row already in the broken state. Because the
  writes now always satisfy the checks, one statement cannot fail or
  partially update the whole billing run.
- Tests (executed): late refund after no payment, after partial
  payment, after full payment, and the reported refund-below-paid case;
  cron returns 200 after each; constraint holds; payment rows unchanged.
- Limitation: the credit is recorded on the refunded statement but is
  not yet auto-applied to the next statement. The next period's
  statement is created normally and must be paid; the recorded credit
  stays visible for a follow-up carry-forward feature. No money is
  lost or double-counted meanwhile.
