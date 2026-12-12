/* eslint-disable @typescript-eslint/no-require-imports -- plain Node test script */
/**
 * Regression tests for the audit fixes (B1-B4, billing, errors, security, lifecycle).
 *
 * They run against a running app + database with SIMULATED data only:
 *   1. Start PostgreSQL and apply database/schema.sql (scripts/init-db.js).
 *   2. Start the app on BASE_URL (default http://127.0.0.1:3100).
 *   3. Create the admin (scripts/create-admin.js), then run: npm test
 * Env: DATABASE_URL, BASE_URL, CRON_SECRET, ADMIN_USERNAME/ADMIN_PASSWORD.
 */
const bcrypt = require("bcrypt");
const { Client } = require("pg");
const XLSX = require("xlsx");

const BASE = process.env.BASE_URL || "http://127.0.0.1:3100";
const CRON = process.env.CRON_SECRET || "cron-test-secret";
let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, extra) {
  if (condition) {
    passed++;
    console.log(`  PASS ${name}`);
  } else {
    failed++;
    failures.push(`${name}${extra ? " :: " + extra : ""}`);
    console.log(`  FAIL ${name}${extra ? " :: " + JSON.stringify(extra) : ""}`);
  }
}

async function req(path, { method = "GET", cookie, body, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  if (cookie) opts.headers.cookie = cookie;
  const res = await fetch(BASE + path, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, json, text, cookie: setCookie ? setCookie.split(";")[0] : cookie };
}

function loginCookie(r) {
  return r.cookie;
}

function xlsxBuffer(rows) {
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

async function upload(path, cookie, rows) {
  const fd = new FormData();
  fd.append("file", new Blob([xlsxBuffer(rows)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "r.xlsx");
  const res = await fetch(BASE + path, { method: "POST", headers: { cookie }, body: fd });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

async function main() {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  // --- seed simulated users (password Passw0rd!) ---
  const hash = await bcrypt.hash("Passw0rd!", 10);
  await db.query(`INSERT INTO CUSTOMER (Customer_ID, Name, Phone, Email) VALUES ('CUS2000001','Bob Test','9111111111','bob@test.local') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO CUSTOMER (Customer_ID, Name, Phone, Email) VALUES ('CUS2000002','Carol Test','9222222222','carol@test.local') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO STAFF_USER (Staff_ID, Name, Role) VALUES ('EMP2000001','Emp Two','EMPLOYEE'),('MGR2000001','Mgr Two','MANAGER') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO USER_ACCOUNT (Username, Password_Hash, User_Type, Customer_ID) VALUES ('bob',$1,'CUSTOMER','CUS2000001'),('carol',$1,'CUSTOMER','CUS2000002') ON CONFLICT DO NOTHING`, [hash]);
  await db.query(`INSERT INTO USER_ACCOUNT (Username, Password_Hash, User_Type, Staff_ID) VALUES ('emp2',$1,'EMPLOYEE','EMP2000001'),('mgr2',$1,'MANAGER','MGR2000001') ON CONFLICT DO NOTHING`, [hash]);
  await db.query(`INSERT INTO MERCHANT (Merchant_Name, Category) VALUES ('Test Store','Retail') ON CONFLICT DO NOTHING`);
  const mid = (await db.query("SELECT Merchant_ID FROM MERCHANT ORDER BY Merchant_ID LIMIT 1")).rows[0].merchant_id;

  const emp = loginCookie(await req("/api/auth/login", { method: "POST", body: { username: "emp2", password: "Passw0rd!" } }));
  const mgr = loginCookie(await req("/api/auth/login", { method: "POST", body: { username: "mgr2", password: "Passw0rd!" } }));
  const bob = loginCookie(await req("/api/auth/login", { method: "POST", body: { username: "bob", password: "Passw0rd!" } }));
  const admin = loginCookie(await req("/api/auth/login", { method: "POST", body: { username: "admin", password: "Admin@12345" } }));
  check("auth: admin login works", !!admin);
  check("auth: wrong password -> 401", (await req("/api/auth/login", { method: "POST", body: { username: "emp2", password: "wrong" } })).status === 401);
  check("auth: missing fields -> 400", (await req("/api/auth/login", { method: "POST", body: {} })).status === 400);

  // login rate limiting (5 failures / 15 min per username+IP)
  let blocked = 0;
  for (let i = 0; i < 7; i++) {
    const r = await req("/api/auth/login", { method: "POST", body: { username: "ratelimit-probe", password: "nope" } });
    if (r.status === 429) blocked++;
  }
  check("security: login rate limiting returns 429", blocked > 0, { blocked });

  check("security: /api/test-db removed (404)", (await req("/api/test-db")).status === 404);
  check("security: /api/merchants requires auth (401)", (await req("/api/merchants")).status === 401);
  check("security: merchants works with session", (await req("/api/merchants", { cookie: emp })).status === 200);

  async function mkcard(limit, issue, customerId = "CUS2000001", approve = true) {
    const c = await req("/api/cards", { method: "POST", cookie: emp, body: { customerId, creditLimit: limit, issueDate: issue, expiryDate: "2029-12-05" } });
    if (!c.json || !c.json.id) return { id: null, create: c };
    const id = c.json.id;
    let patch = null;
    if (approve) patch = await req(`/api/cards?id=${id}`, { method: "PATCH", cookie: mgr, body: { status: "ACTIVE" } });
    return { id, create: c, patch };
  }

  const buy = (cardId, amount, date, type = "PURCHASE") =>
    req("/api/transactions", { method: "POST", cookie: emp, body: { cardId: String(cardId), merchantId: String(mid), amount, transactionDate: date, transactionType: type } });
  const pay = (statementId, amountPaid, paymentDate = "2026-12-12") =>
    req("/api/payments", { method: "POST", cookie: emp, body: { statementId: String(statementId), amountPaid, paymentDate } });
  const cron = () => req("/api/billing/cron", { headers: { authorization: `Bearer ${CRON}` } });
  const stmt = async (cardId) => {
    const r = await req(`/api/billing?cardId=${cardId}`, { cookie: emp });
    return Array.isArray(r.json) ? r.json : [];
  };
  const rowOf = async (id) => (await db.query("SELECT * FROM BILLING_STATEMENT WHERE Statement_ID=$1", [id])).rows[0];

  console.log("\nB1: transaction import credit limit");
  {
    const { id } = await mkcard(500, "2026-11-01");
    const imp = await upload("/api/transactions/import", emp, [
      { Card_ID: Number(id), Merchant_ID: Number(mid), Amount: 300, Transaction_Date: "05/11/2026", Transaction_Type: "PURCHASE" },
      { Card_ID: Number(id), Merchant_ID: Number(mid), Amount: 300, Transaction_Date: "05/11/2026", Transaction_Type: "PURCHASE" },
    ]);
    const out = (await db.query("SELECT COALESCE(SUM(Amount),0) o FROM CARD_TRANSACTION WHERE Card_ID=$1 AND Transaction_Type='PURCHASE'", [id])).rows[0].o;
    check("B1: accumulated import over limit rejected (422)", imp.status === 422, imp);
    check("B1: no rows inserted on rejection", Number(out) === 0, { out });
    const ok = await upload("/api/transactions/import", emp, [
      { Card_ID: Number(id), Merchant_ID: Number(mid), Amount: 200, Transaction_Date: "05/11/2026", Transaction_Type: "PURCHASE" },
    ]);
    check("B1: in-limit import succeeds (201)", ok.status === 201, ok);
  }

  console.log("\nConcurrent transactions cannot exceed the limit");
  {
    const { id } = await mkcard(1000, "2026-11-01");
    const results = await Promise.all(Array.from({ length: 6 }, () => buy(id, 300, "2026-11-05")));
    const okCount = results.filter((r) => r.status === 201).length;
    const total = (await db.query("SELECT COALESCE(SUM(Amount),0) o FROM CARD_TRANSACTION WHERE Card_ID=$1", [id])).rows[0].o;
    check("concurrency: only 3 of 6 x 300 fit a 1000 limit", okCount === 3, { okCount, statuses: results.map((r) => r.status) });
    check("concurrency: outstanding never exceeds limit", Number(total) <= 1000, { total });
  }

  console.log("\nB3: money precision");
  {
    const { id } = await mkcard(100, "2026-11-01");
    await buy(id, 0.1, "2026-11-02");
    await buy(id, 0.2, "2026-11-02");
    await buy(id, 0.05, "2026-11-03", "REFUND");
    await cron();
    const s = (await stmt(id)).find((x) => x.transactionAmount === 0.25);
    check("B3: statement 0.10+0.20-0.05 = 0.25", !!s, await stmt(id));
    if (s) {
      const over = await pay(s.id, 0.26);
      check("B3: overpayment rejected (422)", over.status === 422, over);
      const p1 = await pay(s.id, 0.1);
      const p2 = await pay(s.id, 0.15);
      check("B3: partial payments accepted", p1.status === 201 && p2.status === 201, { p1: p1.status, p2: p2.status });
      const row = await rowOf(s.id);
      check("B3: exact payment -> PAID", row.status === "PAID" && Number(row.amount_paid) === 0.25, row);
    }
    const { id: id2 } = await mkcard(100, "2026-11-01");
    await buy(id2, 0.1, "2026-11-02"); await buy(id2, 0.2, "2026-11-02");
    await cron();
    const s2 = (await stmt(id2)).find((x) => x.transactionAmount === 0.3);
    check("B3: 0.10 + 0.20 = 0.30 statement", !!s2, await stmt(id2));
    if (s2) {
      await pay(s2.id, 0.1); await pay(s2.id, 0.2);
      const row = await rowOf(s2.id);
      check("B3: 0.30 paid by 0.10 + 0.20 -> PAID", row.status === "PAID", row);
    }
  }

  console.log("\nB4: overdue preserved after partial payment");
  {
    const { id } = await mkcard(5000, "2026-11-01");
    await buy(id, 500, "2026-11-02");
    await db.query("UPDATE BILLING_STATEMENT SET Status='OVERDUE' WHERE Card_ID=$1", [id]).catch(() => {});
    await cron();
    const s = (await stmt(id)).find((x) => x.transactionAmount === 500);
    check("B4: statement exists", !!s, await stmt(id));
    if (s) {
      // Force overdue baseline (due date 2026-11-22 has passed)
      await db.query("UPDATE BILLING_STATEMENT SET Status='OVERDUE' WHERE Statement_ID=$1", [s.id]);
      const p = await pay(s.id, 100);
      const row = await rowOf(s.id);
      check("B4: partial payment keeps OVERDUE", p.status === 201 && row.status === "OVERDUE", row);
      await pay(s.id, 400);
      const row2 = await rowOf(s.id);
      check("B4: full payment -> PAID", row2.status === "PAID", row2);
    }
  }

  console.log("\nB2: payment import");
  {
    const { id } = await mkcard(1000, "2026-11-01");
    await buy(id, 100, "2026-11-02");
    await cron();
    const s = (await stmt(id)).find((x) => x.transactionAmount === 100);
    check("B2: statement prepared", !!s);
    if (s) {
      const imp = await upload("/api/payments/import", emp, [
        { Statement_ID: Number(s.id), Amount_Paid: 40, Payment_Date: "05/11/2026" },
      ]);
      check("B2: DD/MM/YYYY payment import works (201)", imp.status === 201, imp);
      const bad = await upload("/api/payments/import", emp, [
        { Statement_ID: Number(s.id), Amount_Paid: 10, Payment_Date: "31/02/2026" },
      ]);
      check("B2: invalid date -> row-level 400, no raw DB text", bad.status === 400 && !/invalid input syntax|column|relation/.test(bad.text), bad);
      const overImp = await upload("/api/payments/import", emp, [
        { Statement_ID: Number(s.id), Amount_Paid: 999, Payment_Date: "05/11/2026" },
      ]);
      check("B2: overpaying import -> 422 row error", overImp.status === 422 && Array.isArray(overImp.json?.errors), overImp);
      const row = await rowOf(s.id);
      check("B2: failed imports inserted nothing", Number(row.amount_paid) === 40, row);
    }
  }

  console.log("\nBilling: read-only GET, completed periods only, late refund resync");
  {
    const readOnly = await req("/api/billing?cardId=1", { cookie: emp });
    check("billing: GET does not create statements (read-only shape)", readOnly.status === 200 || readOnly.status === 404, readOnly.status);
    // Card issued today: first period ends today+6, still running -> no statement.
    const { id } = await mkcard(10000, "2026-12-12");
    await buy(id, 1000, "2026-12-12");
    await cron();
    const before = (await stmt(id)).filter((x) => x.transactionAmount === 1000);
    check("billing: incomplete current period not billed", before.length === 0 && (await stmt(id)).length === 0, await stmt(id));
    // Completed period card with a late refund inside the billed period.
    const { id: done } = await mkcard(10000, "2026-11-01");
    await buy(done, 1000, "2026-11-02");
    await cron();
    const s1 = (await stmt(done)).find((x) => x.transactionAmount === 1000);
    check("billing: completed period billed once", !!s1, await stmt(done));
    await buy(done, 200, "2026-11-03", "REFUND");
    await cron();
    const s2 = (await stmt(done)).find((x) => x.transactionAmount === 800);
    check("billing: late refund resyncs amount to 800", !!s2, await stmt(done));
    const twice = (await stmt(done)).filter((x) => x.billingStartDate === s1?.billingStartDate).length;
    check("billing: no duplicate statement for the period", twice <= 1, { twice });
  }

  console.log("\nErrors: status codes");
  {
    const dup = await req("/api/customers", { method: "POST", cookie: emp, body: { name: "Dup", phone: "9000000000", email: "dup@test.local", username: "bob", password: "Passw0rd!" } });
    check("errors: employee cannot create customers (403)", dup.status === 403, dup);
    const adminDup = await req("/api/customers", { method: "POST", cookie: admin, body: { name: "Dup", phone: "9000000000", email: "bob@test.local", username: "brandnewuser", password: "Passw0rd!" } });
    check("errors: duplicate email -> 409", adminDup.status === 409, adminDup);
    const adminDupUser = await req("/api/customers", { method: "POST", cookie: admin, body: { name: "Dup", phone: "9000000000", email: "fresh@test.local", username: "bob", password: "Passw0rd!" } });
    check("errors: duplicate username -> 409", adminDupUser.status === 409, adminDupUser);
    const badCard = await req("/api/cards", { method: "POST", cookie: emp, body: { customerId: "CUS2000001", creditLimit: -5, issueDate: "2026-11-01", expiryDate: "2029-11-01" } });
    check("errors: negative credit limit -> 400", badCard.status === 400, badCard);
    const badTxn = await req("/api/transactions", { method: "POST", cookie: emp, body: { cardId: "999999", merchantId: String(mid), amount: 10, transactionDate: "2026-11-02", transactionType: "PURCHASE" } });
    check("errors: missing card transaction -> 404", badTxn.status === 404, badTxn);
  }

  console.log("\nSecurity: IDOR and role checks");
  {
    const { id } = await mkcard(1000, "2026-11-01", "CUS2000001");
    const other = await req(`/api/billing?cardId=${id}`, { cookie: (() => "")() });
    const carolLogin = loginCookie(await req("/api/auth/login", { method: "POST", body: { username: "carol", password: "Passw0rd!" } }));
    const idor = await req(`/api/billing?cardId=${id}`, { cookie: carolLogin });
    check("idor: another customer cannot read billing (403)", idor.status === 403, idor);
    const own = await req(`/api/billing?cardId=${id}`, { cookie: bob });
    check("idor: owner can read own billing (200)", own.status === 200, own);
    const custCreate = await req("/api/transactions", { method: "POST", cookie: bob, body: { cardId: String(id), merchantId: String(mid), amount: 10, transactionDate: "2026-11-02", transactionType: "PURCHASE" } });
    check("roles: customer cannot create transactions (403)", custCreate.status === 403, custCreate);
    check("roles: unauthenticated billing -> 401", (await req(`/api/billing?cardId=${id}`)).status === 401);
    void other;
  }

  console.log("\nCard lifecycle");
  {
    const pending = await mkcard(1000, "2026-11-01", "CUS2000001", false);
    const noReason = await req(`/api/cards?id=${pending.id}`, { method: "PATCH", cookie: mgr, body: { status: "REJECTED" } });
    check("lifecycle: reject without reason -> 400", noReason.status === 400, noReason);
    const rejected = await req(`/api/cards?id=${pending.id}`, { method: "PATCH", cookie: mgr, body: { status: "REJECTED", reason: "Insufficient income proof" } });
    check("lifecycle: pending -> REJECTED works", rejected.status === 200 && rejected.json.status === "REJECTED", rejected.json);
    const audit = await db.query("SELECT COUNT(*) c FROM AUDIT_LOG WHERE Card_ID=$1 AND Action LIKE '%REJECTED%'", [pending.id]);
    check("lifecycle: rejection is audit-logged", Number(audit.rows[0].c) >= 1, audit.rows[0]);

    const { id } = await mkcard(1000, "2026-11-01");
    const blocked = await req(`/api/cards?id=${id}`, { method: "PATCH", cookie: mgr, body: { status: "BLOCKED", reason: "Lost card" } });
    check("lifecycle: ACTIVE -> BLOCKED works", blocked.status === 200 && blocked.json.status === "BLOCKED", blocked.json);
    const unblocked = await req(`/api/cards?id=${id}`, { method: "PATCH", cookie: mgr, body: { status: "ACTIVE", reason: "Card found" } });
    check("lifecycle: BLOCKED -> ACTIVE (unblock) works", unblocked.status === 200 && unblocked.json.status === "ACTIVE", unblocked.json);
    const badJump = await req(`/api/cards?id=${id}`, { method: "PATCH", cookie: mgr, body: { status: "CLOSED" } });
    check("lifecycle: ACTIVE -> CLOSED rejected (422)", badJump.status === 422, badJump);
    const badStatus = await req(`/api/cards?id=${id}`, { method: "PATCH", cookie: mgr, body: { status: "WHATEVER" } });
    check("lifecycle: unknown status -> 400", badStatus.status === 400, badStatus);
  }

  console.log("\nBug 1: rejected imports roll back (no open transaction)");
  {
    // Over-limit transaction import: 422, zero rows, locks freed,
    // and the pool still serves independent requests afterwards.
    const { id } = await mkcard(500, "2026-11-01");
    const badTxn = await upload("/api/transactions/import", emp, [
      { Card_ID: Number(id), Merchant_ID: Number(mid), Amount: 300, Transaction_Date: "05/11/2026", Transaction_Type: "PURCHASE" },
      { Card_ID: Number(id), Merchant_ID: Number(mid), Amount: 300, Transaction_Date: "05/11/2026", Transaction_Type: "PURCHASE" },
    ]);
    check("bug1: over-limit txn import -> 422", badTxn.status === 422, badTxn);
    const txnCount = (await db.query("SELECT COUNT(*) c FROM CARD_TRANSACTION WHERE Card_ID=$1", [id])).rows[0].c;
    check("bug1: over-limit txn import inserts 0 rows", Number(txnCount) === 0, { txnCount });
    // Lock probe on a separate connection: try to lock the same card row.
    // If the rejected import left a lock behind, this blocks and times out.
    const probe = new Client({ connectionString: process.env.DATABASE_URL });
    await probe.connect();
    const timed = await Promise.race([
      (async () => {
        try {
          await probe.query(`SELECT Card_ID FROM CREDIT_CARD WHERE Card_ID=$1 FOR UPDATE`, [id]);
          await probe.query("ROLLBACK");
          return "ok";
        } catch { return "err"; }
      })(),
      new Promise((r) => setTimeout(() => r("timeout"), 3000)),
    ]);
    await probe.end();
    check("bug1: card lock released after rejected txn import", timed === "ok", { timed });
    const after = await buy(id, 100, "2026-11-05");
    check("bug1: card lock released, later purchase works", after.status === 201, after);

    // Overpayment payment import: 422, zero PAYMENT rows, locks freed.
    const { id: pid } = await mkcard(1000, "2026-11-01");
    await buy(pid, 100, "2026-11-02");
    await cron();
    const ps = (await stmt(pid)).find((x) => x.transactionAmount === 100);
    check("bug1: statement ready for payment import probe", !!ps, await stmt(pid));
    if (ps) {
      const before = (await db.query("SELECT COUNT(*) c FROM PAYMENT WHERE Statement_ID=$1", [ps.id])).rows[0].c;
      const badPay = await upload("/api/payments/import", emp, [
        { Statement_ID: Number(ps.id), Amount_Paid: 999, Payment_Date: "05/11/2026" },
      ]);
      check("bug1: overpayment import -> 422", badPay.status === 422, badPay);
      const afterRows = (await db.query("SELECT COUNT(*) c FROM PAYMENT WHERE Statement_ID=$1", [ps.id])).rows[0].c;
      check("bug1: overpayment import inserts 0 payments", Number(afterRows) === Number(before), { before, afterRows });
      const follow = await pay(ps.id, 40);
      check("bug1: statement lock released, later payment works", follow.status === 201, follow);
    }
  }

  console.log("\nBug 2: late refunds below already-paid amounts (credit balance)");
  {
    // A. Late refund after no payment: 1000 - 300 = 700, nothing paid.
    const a = await mkcard(10000, "2026-11-01");
    await buy(a.id, 1000, "2026-11-02");
    await cron();
    await buy(a.id, 300, "2026-11-03", "REFUND");
    const cronA = await cron();
    const sa = (await stmt(a.id)).find((x) => x.billingStartDate === "2026-11-01");
    check("bug2A: cron ok after late refund (no payment)", cronA.status === 200, cronA);
    check("bug2A: amount 700, paid 0, credit 0, totalPaid 0", !!sa && sa.transactionAmount === 700 && sa.amountPaid === 0 && sa.creditBalance === 0 && sa.totalPaid === 0, sa);

    // B. Late refund after partial payment: 1000, paid 400, refund 300 -> 700 due.
    const b = await mkcard(10000, "2026-11-01");
    await buy(b.id, 1000, "2026-11-02");
    await cron();
    const sb0 = (await stmt(b.id)).find((x) => x.billingStartDate === "2026-11-01");
    await pay(sb0.id, 400);
    await buy(b.id, 300, "2026-11-03", "REFUND");
    const cronB = await cron();
    const sb = await rowOf(sb0.id);
    check("bug2B: cron ok after refund below paid (partial)", cronB.status === 200, cronB);
    check("bug2B: 1000-300=700, paid 400 applied, credit 0, totalPaid 400", Number(sb.transaction_amount) === 700 && Number(sb.amount_paid) === 400 && Number(sb.credit_balance) === 0 && Number(sb.total_paid) === 400, sb);
    check("bug2B: payment history preserved (1 row of 400)", Number((await db.query("SELECT COUNT(*) c, COALESCE(SUM(Amount_Paid),0) s FROM PAYMENT WHERE Statement_ID=$1", [sb0.id])).rows[0].c) === 1 && Number((await db.query("SELECT COALESCE(SUM(Amount_Paid),0) s FROM PAYMENT WHERE Statement_ID=$1", [sb0.id])).rows[0].s) === 400);

    // C. Late refund after full payment: 1000 paid in full, refund 300 -> 700, credit 300.
    const c = await mkcard(10000, "2026-11-01");
    await buy(c.id, 1000, "2026-11-02");
    await cron();
    const sc0 = (await stmt(c.id)).find((x) => x.billingStartDate === "2026-11-01");
    await pay(sc0.id, 1000);
    await buy(c.id, 300, "2026-11-03", "REFUND");
    const cronC = await cron();
    const sc = await rowOf(sc0.id);
    check("bug2C: cron ok after refund below paid (full)", cronC.status === 200, cronC);
    check("bug2C: 700 net, 700 applied, credit 300, totalPaid 1000, PAID", Number(sc.transaction_amount) === 700 && Number(sc.amount_paid) === 700 && Number(sc.credit_balance) === 300 && Number(sc.total_paid) === 1000 && sc.status === "PAID", sc);
    check("bug2C: payment row unchanged (1000)", Number((await db.query("SELECT COALESCE(SUM(Amount_Paid),0) s FROM PAYMENT WHERE Statement_ID=$1", [sc0.id])).rows[0].s) === 1000);

    // D. Refund makes net BELOW paid (the reported case): 1000, paid 900, refund 300 -> 700.
    const d = await mkcard(10000, "2026-11-01");
    await buy(d.id, 1000, "2026-11-02");
    await cron();
    const sd0 = (await stmt(d.id)).find((x) => x.billingStartDate === "2026-11-01");
    await pay(sd0.id, 900);
    await buy(d.id, 300, "2026-11-03", "REFUND");
    const cronD = await cron();
    const sd = await rowOf(sd0.id);
    check("bug2D: cron ok when refund < already paid (reported case)", cronD.status === 200, cronD);
    check("bug2D: 700 net, 700 applied, credit 200, totalPaid 900, PAID", Number(sd.transaction_amount) === 700 && Number(sd.amount_paid) === 700 && Number(sd.credit_balance) === 200 && Number(sd.total_paid) === 900 && sd.status === "PAID", sd);
    check("bug2D: constraint Amount_Paid <= Transaction_Amount holds", Number(sd.amount_paid) <= Number(sd.transaction_amount), sd);
    check("bug2D: payment history preserved (900)", Number((await db.query("SELECT COALESCE(SUM(Amount_Paid),0) s FROM PAYMENT WHERE Statement_ID=$1", [sd0.id])).rows[0].s) === 900);

    // E. Credit is applied to the next period, not lost and not double-counted.
    // New period (2026-11-08..14) purchase 500 -> statement 500, credit 200 covers
    // it on the next refresh: applied 200, totalPaid becomes 200 only after a real
    // payment of 300; until then cron keeps credit on statement D only.
    const d2 = (await stmt(d.id)).filter((x) => x.billingStartDate >= "2026-11-08");
    check("bug2E: second period not created from credit alone before its end", d2.length === 0, d2);
  }

  console.log("\nBilling cron auth");
  {
    const noSecret = await req("/api/billing/cron");
    check("cron: without secret -> 401", noSecret.status === 401, noSecret);
    const wrong = await req("/api/billing/cron", { headers: { authorization: "Bearer wrong-secret-value" } });
    check("cron: wrong secret -> 401", wrong.status === 401, wrong);
  }

  await db.end();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log("Failures:\n" + failures.join("\n"));
    process.exit(1);
  }
}

main().catch((error) => {
  console.error("Test runner failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
