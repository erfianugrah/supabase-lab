#!/usr/bin/env node
// Per-environment Supabase/Postgres env var counts, digest snapshots and a watcher for a Vercel project.
// Run from the linked project dir (or pass --cwd). Names and counts only; values are hashed in memory.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DEFAULT_PATTERN, ENVIRONMENTS, countByEnv, digestLines, formatCounts, namesFor, parseDotenv, parseEnvLs, watchLine, watchLoop,
} from "./lib.mjs";

const USAGE = `usage: env.mjs <command> [--cwd DIR] [--pattern RE]
  counts [--names]                      per-environment counts of matching variable names
  snap <label> --out DIR                sha256 digest per variable per environment -> DIR/<label>.<env>.tsv
  watch --out FILE [--interval 10] [--stop-file PATH]
                                        append "HH:MM:SSZ production=N preview=N development=N" until the stop file exists
env: VERCEL_BIN (default vercel)`;

const argv = process.argv.slice(2);
const cmd = argv.shift();
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--names") flags.names = true;
  else if (argv[i].startsWith("--")) flags[argv[i].slice(2)] = argv[++i];
  else positional.push(argv[i]);
}
if (!["counts", "snap", "watch"].includes(cmd)) { console.error(USAGE); process.exit(2); }
const pattern = flags.pattern ? new RegExp(flags.pattern) : DEFAULT_PATTERN;
const bin = process.env.VERCEL_BIN || "vercel";
const vercel = (args) => execFileSync(bin, args, { cwd: flags.cwd || process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (cmd === "counts") {
  const rows = parseEnvLs(vercel(["env", "ls"]));
  console.log(formatCounts(countByEnv(rows, pattern)));
  if (flags.names) for (const e of ENVIRONMENTS) console.log(`${e}: ${namesFor(rows, pattern, e).join(" ")}`);
} else if (cmd === "snap") {
  const [label] = positional;
  if (!label || !flags.out) { console.error("snap <label> --out DIR"); process.exit(2); }
  mkdirSync(flags.out, { recursive: true });
  for (const env of ENVIRONMENTS) {
    const dir = mkdtempSync(join(tmpdir(), "vercel-env-"));
    const file = join(dir, "pulled.env");
    try {
      vercel(["env", "pull", file, `--environment=${env}`, "--yes"]);
      const lines = digestLines(parseDotenv(readFileSync(file, "utf8")), pattern);
      writeFileSync(join(flags.out, `${label}.${env}.tsv`), lines.join("\n") + (lines.length ? "\n" : ""));
      console.log(`${label} ${env}: ${lines.length} vars; empty/secret: ${lines.filter((l) => l.includes("EMPTY")).length}`);
    } finally {
      rmSync(file, { force: true }); // the pulled file holds plaintext values
      rmdirSync(dir);
    }
  }
} else {
  if (!flags.out) { console.error("watch --out FILE"); process.exit(2); }
  const stopFile = flags["stop-file"] || `${flags.out}.stop`;
  console.error(`watching every ${flags.interval || 10}s; stop with: touch ${stopFile}`);
  const n = await watchLoop({
    sample: async () => watchLine(new Date(), countByEnv(parseEnvLs(vercel(["env", "ls"])), pattern)),
    append: (line) => appendFileSync(flags.out, line + "\n"),
    sleep,
    stopExists: () => existsSync(stopFile),
    intervalMs: Number(flags.interval || 10) * 1000,
  });
  console.error(`stopped after ${n} samples`);
}
