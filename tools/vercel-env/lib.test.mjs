import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  countByEnv, digestLines, formatCounts, namesFor, parseDotenv, parseEnvLs, watchLine, watchLoop,
} from "./lib.mjs";

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const fixture = readFileSync(here("./fixtures/env-ls.txt"), "utf8");

test("parseEnvLs: skips banner and header, reads names, environments and age", () => {
  const rows = parseEnvLs(fixture);
  assert.equal(rows.length, 9);
  assert.deepEqual(rows[0], { name: "SUPABASE_URL", environments: ["production", "preview", "development"], age: "6m ago" });
  assert.deepEqual(rows.find((r) => r.name === "SUPABASE_SERVICE_ROLE_KEY").environments, ["production"]);
  assert.deepEqual(rows.find((r) => r.name === "POSTGRES_URL").environments, ["production", "preview"]);
  assert.deepEqual(rows.find((r) => r.name === "DATABASE_FLAG").environments, ["production", "preview", "development"]);
});

test("parseEnvLs: empty and error text give no rows", () => {
  assert.deepEqual(parseEnvLs(""), []);
  assert.deepEqual(parseEnvLs("Error: Your codebase isn't linked to a project on Vercel.\n"), []);
});

test("countByEnv: Supabase/Postgres names per environment from the fixture", () => {
  const rows = parseEnvLs(fixture);
  assert.deepEqual(countByEnv(rows), { production: 5, preview: 4, development: 4 });
  assert.equal(formatCounts(countByEnv(rows)), "production=5 preview=4 development=4");
  assert.deepEqual(namesFor(rows, /SUPABASE|POSTGRES/, "development"),
    ["NEXT_PUBLIC_SUPABASE_URL", "POSTGRES_HOST", "SUPABASE_ANON_KEY", "SUPABASE_URL"]);
  assert.deepEqual(countByEnv(rows, /DATABASE|FEATURE/), { production: 2, preview: 2, development: 1 });
});

test("watchLine: UTC timestamp then counts", () => {
  assert.equal(watchLine(new Date("2026-12-10T13:04:26Z"), { production: 18, preview: 18, development: 18 }),
    "13:04:26Z production=18 preview=18 development=18");
});

test("parseDotenv and digestLines: hashed, sorted, blanks flagged, values never in output", () => {
  const env = parseDotenv('SUPABASE_URL="https://example.invalid"\nPOSTGRES_PASSWORD=\nOTHER=x\n# comment\nSUPABASE_ANON_KEY=abc123\n');
  assert.equal(env.get("SUPABASE_URL"), "https://example.invalid");
  const lines = digestLines(env);
  assert.deepEqual(lines.map((l) => l.split("\t")[0]), ["POSTGRES_PASSWORD", "SUPABASE_ANON_KEY", "SUPABASE_URL"]);
  assert.match(lines[0], /EMPTY/);
  assert.match(lines[1], /^SUPABASE_ANON_KEY\t[0-9a-f]{12}$/);
  assert.equal(lines.join("\n").includes("abc123"), false);
  assert.equal(lines.join("\n").includes("example.invalid"), false);
});

test("watchLoop: samples until the stop file appears, then stops promptly", async () => {
  const log = [];
  let stop = false;
  let slept = 0;
  const n = await watchLoop({
    sample: async () => `s${log.length}`,
    append: (l) => { log.push(l); if (log.length === 3) stop = true; },
    sleep: async () => { slept++; },
    stopExists: () => stop,
    intervalMs: 3000,
  });
  assert.equal(n, 3);
  assert.deepEqual(log, ["s0", "s1", "s2"]);
  assert.ok(slept >= 4); // slices of 1000 ms between samples, none after the stop
  assert.equal(await watchLoop({ sample: async () => "x", append: () => {}, sleep: async () => {}, stopExists: () => false, intervalMs: 0, maxSamples: 2 }), 2);
});

// --- CLI and shell tests with stub binaries on a temp dir; nothing here touches vercel or the network ---
function stubDir(files) {
  const dir = mkdtempSync(join(tmpdir(), "vercel-env-test-"));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), body);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

test("env.mjs snap: writes digests, prints counts only, removes the pulled plaintext file", () => {
  const stub = stubDir({
    vercel: `#!/bin/sh
if [ "$1 $2" = "env pull" ]; then printf 'SUPABASE_URL="https://secret-host.invalid"\\nPOSTGRES_PASSWORD=hunter2value\\nUNRELATED=1\\n' >"$3"; echo "$3" >>"$STUB_LOG"; fi
`,
  });
  const out = mkdtempSync(join(tmpdir(), "vercel-env-out-"));
  const log = join(out, "pulled-paths.txt");
  const r = spawnSync("node", [here("./env.mjs"), "snap", "t1", "--out", out], {
    encoding: "utf8", env: { ...process.env, VERCEL_BIN: join(stub, "vercel"), STUB_LOG: log },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /t1 production: 2 vars; empty\/secret: 0/);
  assert.equal((r.stdout + r.stderr).includes("hunter2value"), false);
  assert.equal((r.stdout + r.stderr).includes("secret-host"), false);
  const tsv = readFileSync(join(out, "t1.production.tsv"), "utf8");
  assert.match(tsv, /^POSTGRES_PASSWORD\t[0-9a-f]{12}\nSUPABASE_URL\t[0-9a-f]{12}\n$/);
  for (const p of readFileSync(log, "utf8").trim().split("\n")) assert.equal(existsSync(p), false, `left behind: ${p}`);
  rmSync(stub, { recursive: true }); rmSync(out, { recursive: true });
});

test("env.mjs counts: reads `vercel env ls` fixture through a stub", () => {
  const stub = stubDir({ vercel: `#!/bin/sh\ncat "${here("./fixtures/env-ls.txt")}"\n` });
  const r = spawnSync("node", [here("./env.mjs"), "counts"], { encoding: "utf8", env: { ...process.env, VERCEL_BIN: join(stub, "vercel") } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "production=5 preview=4 development=4");
  rmSync(stub, { recursive: true });
});

function teardown(args, { projects, installs, listStatus, listBody, refStatus }) {
  const stub = stubDir({
    vercel: `#!/bin/sh\ncase "$1 $2" in "project ls") printf '%s\\n' '${projects}';; "integration installations") printf '%s\\n' '${installs}';; esac\n`,
    sx: "#!/bin/sh\nwhile [ \"$1\" != -- ]; do shift; done; shift; SUPABASE_ACCESS_TOKEN=fake-token exec \"$@\"\n",
    curl: `#!/bin/sh
out=""; url=""; while [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift 2;; -w|-H) shift 2;; -sS) shift;; *) url=$1; shift;; esac; done
case "$url" in
  */v1/projects) printf '%s' '${listBody}' >"$out"; printf '${listStatus}';;
  */v1/projects/*) printf '{"status":"REMOVED"}' >"$out"; printf '${refStatus}';;
esac
`,
  });
  const r = spawnSync("sh", [here("./teardown-check.sh"), ...args], {
    encoding: "utf8", env: { ...process.env, VERCEL_BIN: join(stub, "vercel"), SX: join(stub, "sx"), CURL: join(stub, "curl") },
  });
  rmSync(stub, { recursive: true });
  return r;
}

test("teardown-check.sh: clean state exits 0", () => {
  const r = teardown(["--prefix", "demo", "--ref", "abcdefghijklmnopqrst"], {
    projects: "No projects found under demo-team", installs: "No marketplace installations found",
    listStatus: "200", listBody: '[{"name":"other-thing"}]', refStatus: "404",
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /teardown clean/);
  assert.match(r.stdout, /HTTP 404/);
});

test("teardown-check.sh: a leftover project, installation or Supabase project exits 1 and names it", () => {
  const r = teardown(["--prefix", "demo", "--ref", "abcdefghijklmnopqrst", "--no-installations"], {
    projects: "demo-app   https://demo-app.vercel.app   1m ago", installs: "supabase   inst_fake   demo-supabase",
    listStatus: "200", listBody: '[{"name":"demo-db"},{"name":"keep"}]', refStatus: "200",
  });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /REMAINS vercel projects: demo-app/);
  assert.match(r.stdout, /REMAINS vercel installations: demo-supabase/);
  assert.match(r.stdout, /REMAINS supabase projects \(by name\): demo-db/);
  assert.match(r.stdout, /REMAINS supabase project abcdefghijklmnopqrst: HTTP 200/);
  assert.match(r.stdout, /NOT clean \(5 finding/);
  assert.equal((r.stdout + r.stderr).includes("fake-token"), false);
});

test("teardown-check.sh: an API error is a failure, not a clean pass; missing prefix exits 2", () => {
  const r = teardown(["--prefix", "demo"], {
    projects: "No projects found", installs: "No marketplace installations found", listStatus: "401", listBody: "{}", refStatus: "404",
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /ERROR   GET \/v1\/projects returned HTTP 401/);
  const r2 = spawnSync("sh", [here("./teardown-check.sh")], { encoding: "utf8" });
  assert.equal(r2.status, 2);
});
