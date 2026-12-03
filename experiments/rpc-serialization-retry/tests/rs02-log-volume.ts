/**
 * RS02 - how many bytes of server log one client request costs when it raises
 * 40001 and PostgREST retries it, and what a looping request writes per second.
 *
 * Postgres writes every failed attempt as an ERROR line, a CONTEXT line and a
 * STATEMENT line (the full statement text PostgREST generated), because
 * log_min_messages is `warning` and log_min_error_statement is `error`. The
 * module reads the container's stderr back with `docker logs`: the image ships
 * `logging_collector = off`, so stderr is its log (RS00 records the settings
 * from pg_settings).
 *
 * Per PostgREST version, image logging as shipped:
 *   bounded   POST rs_flaky with k = 0, 10, 100, 1000 (fails k entries, then
 *             succeeds): log bytes and ERROR lines per request, per entry.
 *             On a version that does not retry, k > 0 fails at the first
 *             entry, so the request costs one failed entry whatever k is.
 *   loop      rs_raise_40001 for 4 s, then stopped (retrying versions only):
 *             log bytes per entry and per second as this host ran it.
 * Platform version only (14.18), k = 200, other logging settings applied with
 * ALTER SYSTEM (or ALTER ROLE for the last) and reset after each arm:
 *   stock         the compiled-in defaults for log_line_prefix and
 *                 log_statement (boot_val; RS00 lists them)
 *   all           log_statement = all
 *   no_stmt_text  log_min_error_statement = panic (no STATEMENT line)
 *   terse         log_error_verbosity = terse
 *   role_fatal    ALTER ROLE authenticator SET log_min_messages = fatal, run
 *                 as the `postgres` role (is it allowed, and does it silence
 *                 the lines)
 *
 * Computed, not measured: any figure per hour or per day. Those are the
 * measured bytes per second times 3600 or 86400 and depend on the host's
 * loop rate, which varied by 4x between runs on this shared Docker host.
 *
 * Not measured: the managed platform's log pipeline, rotation or retention
 * (a hosted project writes through its own collector), the size of a volume.
 */
import type { Ctx, TestModule, TestResult } from "../../../harness/src/types";
import { PLATFORM_VERSION, selectVersions, type VersionSpec } from "../lib/versions";
import { API_NAME, docker, skipReason, tryq, withStack, type Stack } from "../lib/rig";
import { runBounded, runLoop } from "../lib/trial";
import { perItem, perSecond, range, replyCell, verdict } from "../lib/measure";

const ID = "RS02";
const TRIALS = Number(process.env.RS_TRIALS ?? "3");

async function boundedArm(
  s: Stack,
  m: Record<string, string | number>,
  tag: string,
  k: number,
  retries: boolean,
  dev: (l: string, ok: boolean) => void,
  checkLines = true,
): Promise<void> {
  const bytes: number[] = [];
  const perAttempt: number[] = [];
  const lines: number[] = [];
  let status = "";
  for (let i = 1; i <= TRIALS; i++) {
    const r = await runBounded(s, "/rpc/rs_flaky", JSON.stringify({ k }), 60_000);
    dev(`${tag} trial ${i}: the docker log was not rotated during the request`, r.d.logValid);
    bytes.push(r.d.logBytes);
    lines.push(r.d.errLines);
    const entries = r.d.attempts;
    const pa = perItem(r.d.logBytes, r.d.errLines);
    if (pa !== null) perAttempt.push(pa);
    status = replyCell(r.reply);
    if (retries) dev(`${tag} trial ${i}: ${k + 1} entries`, entries === k + 1);
    else dev(`${tag} trial ${i}: one entry`, entries === 1 || k === 0);
    if (checkLines) dev(`${tag} trial ${i}: ERROR lines equal failed entries`, r.d.errLines === Math.min(entries, retries ? k : 1) || (k === 0 && r.d.errLines === 0));
  }
  m[`${tag}_client`] = status;
  m[`${tag}_log_bytes_per_request`] = range(bytes);
  m[`${tag}_error_lines_per_request`] = range(lines);
  if (perAttempt.length) m[`${tag}_log_bytes_per_failed_entry`] = range(perAttempt, 1);
}

async function runVersion(spec: VersionSpec): Promise<TestResult> {
  const m: Record<string, string | number> = {};
  const devs: string[] = [];
  const dev = (label: string, ok: boolean) => {
    if (!ok) devs.push(label);
  };

  await withStack(spec, async (s: Stack) => {
    m.postgrest_reports = (await docker(["run", "--rm", "--memory", "256m", spec.ref, "postgrest", "--version"])).out.trim();
    await s.startApi();
    for (const k of spec.retriesOn40001 ? [0, 10, 100, 1000] : [0, 1000]) await boundedArm(s, m, `shipped_k${k}`, k, spec.retriesOn40001, dev);

    if (spec.retriesOn40001) {
      const perEntry: number[] = [];
      const perSec: number[] = [];
      for (let i = 1; i <= TRIALS; i++) {
        const r = await runLoop(s, { path: "/rpc/rs_raise_40001", abortMs: 4000, tailMs: 0, maxAttempts: 60_000 });
        dev(`loop ${i}: the docker log was not rotated during the loop`, r.d.logValid);
        const pe = perItem(r.d.logBytes, r.d.errLines);
        const rate = perSecond(r.attemptsAtAbort, 4000);
        m[`loop${i}_entries_in_4s`] = r.attemptsAtAbort;
        m[`loop${i}_entries_total_until_postgrest_killed`] = r.d.attempts;
        m[`loop${i}_error_lines_in_log`] = r.d.errLines;
        m[`loop${i}_log_bytes`] = r.d.logBytes;
        if (pe !== null) perEntry.push(pe);
        if (rate !== null) perSec.push(Math.round(rate * (pe ?? 0)));
        dev(`loop ${i}: the log holds the entries the sequence counted`, Math.abs(r.d.errLines - r.d.attempts) <= Math.max(5, r.d.attempts * 0.01));
      }
      m.loop_log_bytes_per_entry = range(perEntry, 1);
      m.loop_log_bytes_per_second_first_4s = range(perSec);
    }

    if (spec.v === PLATFORM_VERSION) {
      await s.startApi(); // the loop arm killed PostgREST
      const arms: { tag: string; sets: Record<string, string>; names: string[] }[] = [
        { tag: "stock", sets: { log_line_prefix: "%m [%p] ", log_statement: "none" }, names: ["log_line_prefix", "log_statement"] },
        { tag: "all", sets: { log_statement: "all" }, names: ["log_statement"] },
        { tag: "no_stmt_text", sets: { log_min_error_statement: "panic" }, names: ["log_min_error_statement"] },
        { tag: "terse", sets: { log_error_verbosity: "terse" }, names: ["log_error_verbosity"] },
      ];
      for (const a of arms) {
        await s.setServer(a.sets);
        await boundedArm(s, m, `${a.tag}_k200`, 200, true, dev);
        await s.resetServer(a.names);
      }
      // ALTER ROLE as `postgres` (what a project owner can run), then the same request.
      const pg = await s.client("postgres");
      try {
        const alter = await tryq(pg, "alter role authenticator set log_min_messages = 'fatal'");
        m.role_fatal_alter_as_postgres = alter.ok ? "ok" : `ERR ${alter.code}: ${alter.err}`;
        if (alter.ok) {
          await s.startApi(); // new connections pick up the role setting
          await boundedArm(s, m, "role_fatal_k200", 200, true, dev, false);
          await tryq(pg, "alter role authenticator reset log_min_messages");
        }
      } finally {
        await pg.end();
      }
    }
  });

  const v = verdict(devs, spec.retriesOn40001 ? "every failed entry of a retried request is an ERROR + CONTEXT + STATEMENT record in the log; bytes per entry are constant" : "a failing request costs one failed entry");
  return { id: `${ID}-v${spec.v}`, title: `Log bytes per request, PostgREST ${spec.v}`, status: v.status === "pass" ? "info" : "fail", detail: v.detail, measurements: m };
}

const mod: TestModule = {
  id: ID,
  title: "Server log bytes per client request that raises 40001",
  where: "local",
  requires: [],
  destructive: true,
  // A hang (a promise that never settles) abandons this module only and still writes the artifact.
  timeoutMs: 3_600_000,
  async run(_ctx: Ctx): Promise<TestResult[]> {
    const why = await skipReason();
    if (why) return [{ id: ID, title: this.title, status: "skip", detail: why }];
    const out: TestResult[] = [];
    for (const spec of selectVersions()) {
      try {
        out.push(await runVersion(spec));
      } catch (e) {
        await docker(["rm", "-f", API_NAME]);
        out.push({ id: `${ID}-v${spec.v}`, title: this.title, status: "fail", detail: `threw: ${(e as Error).message}` });
      }
    }
    return out;
  },
};

export default mod;
