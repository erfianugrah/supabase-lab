/**
 * Where the test modules come from. A `bun build --compile` binary can only
 * reach what the generated registry (src/tests.generated.ts, written by
 * scripts/gen-registry.ts) imports statically. From source nothing needs that
 * file, and trusting it is wrong: a copy left by an earlier `bun run gen`
 * hides `--tests` and every module added since (#249). So from source the
 * modules are scanned from the tree, with the same discovery and the same
 * `experiment` stamp the generator uses.
 */
import { realpathSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";
import type { TestModule } from "./types";

export const EXPERIMENTS_ROOT = resolve(import.meta.dir, "../../experiments");

/** True inside a `bun build --compile` binary, whose modules live under /$bunfs/. */
export function runningCompiled(url: string = import.meta.url): boolean {
  return url.includes("/$bunfs/");
}

/** realpath when the path exists: a symlinked tmp or home dir must not hide a dir inside the tree. */
const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The experiment a tests dir belongs to, or undefined for a dir outside the experiments tree. */
export function experimentOf(dir: string, root: string = EXPERIMENTS_ROOT): string | undefined {
  const first = relative(real(root), real(dir)).split("/")[0];
  return first && first !== ".." ? first : undefined;
}

/** Every `experiments/<name>/tests` dir, in the order gen-registry registers them. */
export async function experimentTestDirs(root: string = EXPERIMENTS_ROOT): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const dirs: string[] = [];
  for (const e of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    const candidate = resolve(root, e.name, "tests");
    try {
      await readdir(candidate);
      dirs.push(candidate);
    } catch {
      // an experiment with no tests dir is legitimate (infra-only)
    }
  }
  return dirs;
}

/** Import every module in the dirs; a module under experiments/<name>/ is stamped with <name>. */
export async function scanTests(dirs: string[]): Promise<TestModule[]> {
  const mods: TestModule[] = [];
  for (const dir of dirs) {
    const abs = resolve(dir);
    const experiment = experimentOf(abs);
    const files = (await readdir(abs)).filter((f) => (f.endsWith(".ts") || f.endsWith(".js")) && !f.endsWith(".test.ts"));
    for (const f of files.sort()) {
      const m = (await import(resolve(abs, f))) as { default?: TestModule };
      if (!m.default?.id) console.warn(`  ${f}: no default-exported TestModule, ignored`);
      else mods.push(experiment ? { ...m.default, experiment } : m.default);
    }
  }
  return mods;
}
