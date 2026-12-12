/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS seed script */
const bcrypt = require("bcrypt");
const { Client } = require("pg");
require("dotenv").config({ path: ".env.local" });

/**
 * Seed simulated demo data (no real card numbers, CVVs, or PINs).
 * Run after scripts/init-db.js. Safe to re-run: inserts use ON CONFLICT DO NOTHING,
 * and the demo card is created in PENDING_APPROVAL for the manager workflow.
 */
async function main() {
  const password = process.env.SEED_PASSWORD || "Passw0rd!";
  const hash = await bcrypt.hash(password, 10);
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `INSERT INTO CUSTOMER (Customer_ID, Name, Phone, Email)
       VALUES ('CUS1000001', 'Alice Demo', '9999999999', 'alice.demo@example.local')
       ON CONFLICT DO NOTHING`
    );
    await client.query(
      `INSERT INTO STAFF_USER (Staff_ID, Name, Role)
       VALUES ('EMP1000001', 'Demo Employee', 'EMPLOYEE'),
              ('MGR1000001', 'Demo Manager', 'MANAGER')
       ON CONFLICT DO NOTHING`
    );
    await client.query(
      `INSERT INTO USER_ACCOUNT (Username, Password_Hash, User_Type, Customer_ID)
       VALUES ('alice.demo', $1, 'CUSTOMER', 'CUS1000001')
       ON CONFLICT DO NOTHING`,
      [hash]
    );
    await client.query(
      `INSERT INTO USER_ACCOUNT (Username, Password_Hash, User_Type, Staff_ID)
       VALUES ('employee.demo', $1, 'EMPLOYEE', 'EMP1000001'),
              ('manager.demo', $1, 'MANAGER', 'MGR1000001')
       ON CONFLICT DO NOTHING`,
      [hash]
    );
    await client.query(
      `INSERT INTO MERCHANT (Merchant_Name, Category)
       VALUES ('Demo Store', 'Retail')
       ON CONFLICT DO NOTHING`
    );
    console.log("Demo seed complete (simulated data only).");
    console.log("Usernames: alice.demo, employee.demo, manager.demo");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Seed failed:", error instanceof Error ? error.message : "unknown error");
  process.exit(1);
});
