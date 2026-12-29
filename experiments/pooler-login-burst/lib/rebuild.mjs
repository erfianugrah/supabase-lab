// Rebuild out/<stamp>/summary.{md,json} from evidence/<stamp>/ after a run that
// was killed before it wrote its summary (orchestrate.mjs --rebuild <stamp>).
// Step windows come from load-Sxx.json started_at/ended_at; a step without a
// load file (baseline, or one cut off mid-step) falls back to its run.log line
// and the configured duration. Facts the run never wrote stay null.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { markdown, mergeLoad, parseProbe, stepRow } from "./report.mjs";

const readJsonl = (f) =>
  existsSync(f)
    ? readFileSync(f, "utf8").split("\n").filter(Boolean).flatMap((l) => {
        try {
          return [JSON.parse(l)];
        } catch {
          return [];
        }
      })
    : [];

/** Parse "[HH:MM:SS] S05 tls 400/s rep 1" lines against the run's UTC date. */
export function stepLines(log, day) {
  const out = [];
  for (const m of log.matchAll(/^\[(\d\d:\d\d:\d\d)\] (S\d+) (\w+) (\d+)\/s rep (\d+)$/gm)) {
    out.push({ id: m[2], variant: m[3], rate: Number(m[4]), rep: Number(m[5]), t_log: Date.parse(`${day}T${m[1]}Z`) });
  }
  return out;
}

export function rebuild(root, stamp, { durS = 60, restS = 30 } = {}) {
  const ev = path.join(root, "evidence", stamp);
  const log = readFileSync(path.join(ev, "run.log"), "utf8");
  const day = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
  const probe = parseProbe(readFileSync(path.join(ev, "probe.jsonl"), "utf8"));
  const scrapes = readJsonl(path.join(ev, "metrics.jsonl")).filter((s) => s.pgb);
  const activity = readJsonl(path.join(ev, "activity.jsonl")).filter((s) => !s.err);
  const rows = [];
  let cut = null;
  for (const s of stepLines(log, day)) {
    const lf = path.join(ev, `load-${s.id}.json`);
    const step = { ...s, mode: s.variant === "baseline" ? "none" : s.variant, load: null };
    if (existsSync(lf)) {
      const raw = JSON.parse(readFileSync(lf, "utf8"));
      step.t_start = Math.min(...raw.map((r) => r.started_at));
      step.t_end = step.t_start + durS * 1000;
      step.load = mergeLoad(raw);
    } else if (s.variant === "baseline") {
      step.t_start = s.t_log;
      step.t_end = s.t_log + durS * 1000;
    } else {
      cut = s.id; // killed mid-step: no load result, window unknown
      continue;
    }
    rows.push(stepRow(step, probe, scrapes, activity, restS * 1000));
  }
  const facts = {
    mode: "rebuilt", stamp, plan: "team (lab org)", region: "ap-southeast-1", size: /creating (\S+) project/.exec(log)?.[1] ?? null,
    vantage: "see run.log", config: { durS, restS }, image: { app_version: /image (\S+);/.exec(log)?.[1] ?? null },
    pgbouncer: { pgbouncer_release: /pgbouncer bundled (\S+)/.exec(log)?.[1] ?? null },
    pooler_config: null, comparison_path: /comparison path: (\S+)/.exec(log)?.[1] ?? null, comparison_reason: "from run.log",
    plaintext: { accepted: /plaintext on 6543: accepted/.test(log), detail: "" }, pgbouncer_families: [],
    probe_samples: probe.samples.length, probe_error_lines: probe.errors.length, metrics_scrapes: scrapes.length, activity_samples: activity.length,
    cut_mid_step: cut, cleanup: /cleanup: (.+)$/m.exec(log)?.[1] ?? "not run (process killed); verify separately", host_drift_ms: null,
  };
  const out = path.join(root, "out", stamp);
  mkdirSync(out, { recursive: true });
  // Raw evidence carries the ref and the db address; scrub them from the summary.
  const ref = existsSync(path.join(ev, "ref.txt")) ? readFileSync(path.join(ev, "ref.txt"), "utf8").trim() : "";
  const scrub = (t) => (ref ? t.split(ref).join("<redacted>") : t).replace(/\b[0-9a-f]{1,4}(?::[0-9a-f]{0,4}){4,7}\b/gi, "<addr>");
  writeFileSync(path.join(out, "summary.json"), scrub(JSON.stringify({ facts, steps: rows }, null, 1)));
  writeFileSync(path.join(out, "summary.md"), scrub(markdown(facts, rows)));
  return { out, steps: rows.length, cut };
}
