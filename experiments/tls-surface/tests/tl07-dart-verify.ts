/**
 * TL07 - what a Dart client (`dart:io` HttpClient) reports for each way a
 * server certificate can be wrong. Client side: no Supabase project, nothing
 * leaves 127.0.0.1.
 *
 * Six leaves are generated with openssl (lib/localcerts.ts) - in date, expired,
 * not yet valid, naming another host, chained to a root the client is not
 * given, self-signed - and served on loopback with `Bun.serve`. The Dart probe
 * (lib/dart-verify-probe.dart) fetches each under three settings: no
 * `badCertificateCallback`, a callback returning false, a callback returning
 * true. Two trust sets: a context that trusts only the test root (so each
 * case has exactly one thing wrong) and the platform default store (which has
 * neither test root, the position of a client behind a TLS-intercepting
 * proxy).
 *
 * The question behind it: can an app tell an expired certificate from an
 * untrusted root from the exception alone? Every refusal's text is a column
 * and `distinct_errors` counts how many different ones there were; what the
 * callback is handed (the leaf, with its dates) is the other way to tell.
 * It says what the orchestrator's own Dart runtime does (the version and OS
 * are columns), not what Dart on a phone does.
 *
 * Runs from source on the orchestrator (the Dart file is read next to this
 * module); skips with a reason when `dart` is not on PATH.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { TestModule, TestResult } from "../../../harness/src/types";
import { CUSTOM_ROOT_CASES, SYSTEM_ROOT_CASES, buildProbes, parseDartOutput, summariseArm } from "../lib/dart-verify";
import { generate, type CertName } from "../lib/localcerts";

const PROBE = resolve(import.meta.dir, "../lib/dart-verify-probe.dart");

const mod: TestModule = {
  id: "TL07",
  title: "Dart client: what each bad certificate looks like to the app (local servers, no project)",
  where: "local",
  requires: ["openssl"],
  timeoutMs: 240_000,
  async run(ctx) {
    if (!Bun.which("dart")) return [{ id: "TL07", title: mod.title, status: "skip", detail: "dart is not on PATH" }];
    const dir = await mkdtemp(join(tmpdir(), "tl07-"));
    const servers: ReturnType<typeof Bun.serve>[] = [];
    try {
      const certs = await generate(dir);
      const ports = {} as Record<CertName, number>;
      for (const s of certs.specs) {
        const leaf = certs.leaves[s.name];
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          tls: { cert: await Bun.file(leaf.cert).text(), key: await Bun.file(leaf.key).text() },
          fetch: () => new Response("ok"),
        });
        servers.push(server);
        ports[s.name] = server.port as number;
      }
      const probes = [
        ...buildProbes("custom-roots", CUSTOM_ROOT_CASES, ports, certs.rootA),
        ...buildProbes("system-roots", SYSTEM_ROOT_CASES, ports, certs.rootA),
      ];
      const spec = join(dir, "probes.json");
      await writeFile(spec, JSON.stringify(probes));
      ctx.log(`${probes.length} probes against ${servers.length} loopback servers`);
      const proc = Bun.spawn(["dart", "run", PROBE, spec], { cwd: dir, stdout: "pipe", stderr: "pipe", timeout: 150_000 });
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      const out = parseDartOutput(stdout);
      if (!out) {
        return [{ id: "TL07", title: mod.title, status: "fail", detail: `the Dart probe produced no result (exit ${proc.exitCode})`, evidence: `${stdout}\n${stderr}`.slice(-4000) }];
      }
      const rows: TestResult[] = [
        summariseArm("custom-roots", "Dart HttpClient trusting only the test root: one fault per certificate", CUSTOM_ROOT_CASES, certs.specs, out),
        summariseArm("system-roots", "Dart HttpClient with the platform trust store: a chain to an unknown root, and a self-signed leaf", SYSTEM_ROOT_CASES, certs.specs, out),
      ];
      return rows;
    } finally {
      for (const s of servers) s.stop(true);
      await rm(dir, { recursive: true, force: true });
    }
  },
};
export default mod;
