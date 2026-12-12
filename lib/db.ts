import { Pool, types } from "pg";

types.setTypeParser(1082, (value) => value);

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    // Neon/Vercel serverless: keep few connections. SSL is on in the
    // connection string (sslmode=require for Neon endpoints).
    max: 1,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000,
    options: "-c timezone=Asia/Kolkata",
});

export default pool;