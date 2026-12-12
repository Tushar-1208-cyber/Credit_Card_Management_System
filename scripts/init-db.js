/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS setup script */
const fs = require("fs");
const path = require("path");
const { Client } = require("pg");
require("dotenv").config({ path: ".env.local" });

/** Apply database/schema.sql (repeatable) and any database/migrations/*.sql in order. */
async function main() {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const schemaPath = path.join(__dirname, "..", "database", "schema.sql");
    await client.query(fs.readFileSync(schemaPath, "utf8"));
    console.log("Schema applied (repeatable).");

    const migrationsDir = path.join(__dirname, "..", "database", "migrations");
    if (fs.existsSync(migrationsDir)) {
      const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
      for (const file of files) {
        await client.query(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
        console.log(`Migration applied: ${file}`);
      }
    }
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Database initialization failed:", error instanceof Error ? error.message : "unknown error");
  process.exit(1);
});
