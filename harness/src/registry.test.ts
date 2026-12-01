import { describe, expect, test } from "bun:test";
import { copyFile, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { experimentOf, runningCompiled } from "./registry";
import type { RunArtifact } from "./types";

describe("runningCompiled", () => {
  test("a bun --compile binary serves its modules from /$bunfs/", () => {
    expect(runningCompiled("file:///$bunfs/root/pvlab")).toBe(true);
  });
  test("running from a checkout is not compiled", () => {
    expect(runningCompiled("file:///home/u/lab/harness/src/run.ts")).toBe(false);
  });
});

describe("experimentOf", () => {
  const root = "/lab/experiments";
  test("names the experiment a tests dir belongs to", () => {
    expect(experimentOf("/lab/experiments/restore-paths/tests", root)).toBe("restore-paths");
  });
  test("a dir outside the experiments tree has no experiment", () => {
    expect(experimentOf("/tmp/fixture/tests", root)).toBeUndefined();
    expect(experimentOf("/lab/experiments", root)).toBeUndefined();
  });
});

/**
 * End to end, from source, with a stale registry sitting next to run.ts: the
 * file a previous `bun run gen` left behind lists one module that no longer
 * exists and none of the new ones (#249). run.ts is copied into a temp lab
 * layout (harness/src beside experiments/) so the real registry file in the
 * checkout is never touched.
 */
describe("run.ts from source with a stale tests.generated.ts", () => {
  const mod = (id: string) => `export default {
  id: "${id}", title: "${id} fixture", where: "local",
  async run() { return { id: "${id}", title: "${id} fixture", status: "pass" }; },
};`;

  async function inLab<T>(fn: (lab: string) => Promise<T>): Promise<T> {
    const lab = await mkdtemp(join(tmpdir(), "pvlab-registry-"));
    try {
      const src = join(lab, "harness", "src");
      await Bun.$`mkdir -p ${src} ${join(lab, "experiments/alpha/tests")} ${join(lab, "experiments/beta/tests")} ${join(lab, "loose")}`.quiet();
      for (const f of await readdir(import.meta.dir)) {
        if (f.endsWith(".ts") && !f.endsWith(".test.ts") && f !== "tests.generated.ts") {
          await copyFile(join(import.meta.dir, f), join(src, f));
        }
      }
      await writeFile(
        join(src, "tests.generated.ts"),
        `export const tests = [{ id: "STALE01", title: "stale", where: "local", experiment: "alpha", async run() { return { id: "STALE01", title: "stale", status: "pass" }; } }];\n`,
      );
      await writeFile(join(lab, "experiments/alpha/tests/a01.ts"), mod("A01"));
      await writeFile(join(lab, "experiments/beta/tests/b01.ts"), mod("B01"));
      await writeFile(join(lab, "loose/l01.ts"), mod("L01"));
      return await fn(lab);
    } finally {
      await rm(lab, { recursive: true, force: true });
    }
  }

  async function pvlab(lab: string, args: string[]) {
    const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", PVLAB_ALLOW_SLEEP: "1" };
    const proc = Bun.spawn(["bun", join(lab, "harness/src/run.ts"), "--where", "local", ...args], {
      cwd: lab,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
    const kill = setTimeout(() => proc.kill(), 20_000);
    const code = await proc.exited;
    clearTimeout(kill);
    const log = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
    return { code, log };
  }

  const listed = (log: string) => [...log.matchAll(/^ {2}(\S+)\s+local/gm)].map((m) => m[1]);

  test("--tests scans that directory, not the registry", async () => {
    await inLab(async (lab) => {
      const { code, log } = await pvlab(lab, ["--tests", join(lab, "loose"), "--list"]);
      expect(code, log).toBe(0);
      expect(listed(log)).toEqual(["L01"]);
    });
  }, 30_000);

  test("--tests on an experiment's dir runs its modules under that experiment", async () => {
    await inLab(async (lab) => {
      const out = join(lab, "out");
      const tests = join(lab, "experiments/alpha/tests");
      const { code, log } = await pvlab(lab, ["--tests", tests, "--experiment", "alpha", "--out", out]);
      expect(code, log).toBe(0);
      const json = (await readdir(out)).find((f) => f.endsWith(".json"))!;
      const run = (await Bun.file(join(out, json)).json()) as RunArtifact;
      expect(run.results.map((r) => [r.id, r.status])).toEqual([["A01", "pass"]]);
    });
  }, 30_000);

  test("no --tests lists every experiment's modules from the tree, not the registry", async () => {
    await inLab(async (lab) => {
      const { code, log } = await pvlab(lab, ["--list"]);
      expect(code, log).toBe(0);
      expect(listed(log)).toEqual(["A01", "B01"]);
    });
  }, 30_000);

  test("no --tests: --experiment still scopes a run to one experiment", async () => {
    await inLab(async (lab) => {
      const out = join(lab, "out");
      const { code, log } = await pvlab(lab, ["--experiment", "beta", "--out", out]);
      expect(code, log).toBe(0);
      const json = (await readdir(out)).find((f) => f.endsWith(".json"))!;
      const run = (await Bun.file(join(out, json)).json()) as RunArtifact;
      expect(run.results.map((r) => [r.id, r.status])).toEqual([["B01", "pass"]]);
    });
  }, 30_000);
});
