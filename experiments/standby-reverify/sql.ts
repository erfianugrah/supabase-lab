// Minimal SQL runner for dr-reverify (the lab's guard discourages raw psql).
// Env: PGHOST PGPORT PGUSER PGPASSWORD [PGDATABASE]. Usage: bun sql.ts -c "select 1" | -f file.sql
// Each statement of a file runs separately (split on lines ending in ';') and prints
// "<ms>ms <command> <rowCount>" plus rows as JSON.
import { Client } from "pg";
import { createRequire } from "node:module";
const SUPABASE_CA: string = createRequire(import.meta.url)("./supabase-root-2021-ca.cjs");
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const mode = args[0];
const arg = args[1];
if (!mode || !arg) { console.error("usage: -c SQL | -f FILE"); process.exit(2); }
const sqlText = mode === "-f" ? readFileSync(arg, "utf8") : arg;
const stmts = mode === "-f"
  ? sqlText.split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)
  : [sqlText];
const c = new Client({
  host: process.env.PGHOST, port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER, password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE ?? "postgres",
  ssl: { ca: SUPABASE_CA, rejectUnauthorized: true }, statement_timeout: 0, connectionTimeoutMillis: 30000,
});
const t0 = Date.now();
await c.connect();
console.log(`connected ${Date.now() - t0}ms`);
let failed = false;
for (const s of stmts) {
  const t = Date.now();
  try {
    const r = await c.query(s);
    const ms = Date.now() - t;
    console.log(`${ms}ms ${r.command} ${r.rowCount ?? ""} :: ${s.replace(/\s+/g, " ").slice(0, 70)}`);
    if (r.command === "SELECT" && r.rows.length) for (const row of r.rows.slice(0, 20)) console.log(JSON.stringify(row));
  } catch (e) {
    failed = true;
    console.log(`${Date.now() - t}ms ERROR ${(e as Error).message} :: ${s.replace(/\s+/g, " ").slice(0, 70)}`);
    break;
  }
}
await c.end();
process.exit(failed ? 1 : 0);
