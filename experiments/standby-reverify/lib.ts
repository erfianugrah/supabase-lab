// connect(side): session-pooler client for the primary (us-west-2) or standby (us-east-1).
import { Client } from "pg";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
const CA: string = createRequire(import.meta.url)("./supabase-root-2021-ca.cjs");
const dir = new URL(".", import.meta.url).pathname;
const [P, S] = readFileSync(dir + "evidence/refs", "utf8").trim().split(/\s+/);
const W = homedir() + "/.local/state/agent-work/standby-reverify/";
export async function connect(side: "primary" | "standby") {
  const primary = side === "primary";
  const c = new Client({
    host: primary ? "aws-0-us-west-2.pooler.supabase.com" : readFileSync(dir + "evidence/standby-pooler-host", "utf8").trim(),
    port: 5432, user: "postgres." + (primary ? P : S), password: readFileSync(W + "pw-" + side, "utf8").trim(),
    database: "postgres", ssl: { ca: CA, rejectUnauthorized: true }, statement_timeout: 0, connectionTimeoutMillis: 30000,
  });
  await c.connect();
  return c;
}
export const now = () => new Date().toISOString().slice(11, 23);
