// UC16 – entry point for the trace command (see trace.ts). Reads the same root .env as the
// worker; DATABASE_URL picks the database to read.

import { fileURLToPath } from "node:url";
import { config } from "dotenv";

// Before the database client is imported: it reads DATABASE_URL as it loads.
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");

const { pool } = await import("@canvasplus/database");
const { runTrace } = await import("./trace");

try {
  process.exitCode = await runTrace(process.argv.slice(2), (text) => process.stdout.write(text));
} finally {
  await pool.end();
}
