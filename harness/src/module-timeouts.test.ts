/**
 * Download- and upload-heavy modules declare a module-level `timeoutMs` (#250).
 *
 * #236 added `TestModule.timeoutMs` (settle.ts) for a hang that still holds a
 * handle, such as a download that never delivers; passing `timeoutMs` to one
 * `sh`/`run` call does not cover a promise awaited outside such a call. The
 * floor per module is its longest published run, so a ceiling below it would
 * abandon a run that was working.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { TestModule } from "./types";

const EXPERIMENTS = resolve(import.meta.dir, "../../experiments");

// Longest published run per module (the max durationMs in its out/*.json).
const LONGEST_RUN_MS: Record<string, number> = {
  "cli-surface/tests/cl23-native-libc": 52_821,
  "client-keyed-objects/tests/ck08-ciphertext-only": 95_421,
  "storage-surface/tests/ss03-large-objects": 2_565_503,
};

describe("module-level timeoutMs", () => {
  for (const [path, longest] of Object.entries(LONGEST_RUN_MS)) {
    test(`${path} declares one well above its longest run`, async () => {
      const mod = (await import(`${EXPERIMENTS}/${path}.ts`)).default as TestModule;
      expect(mod.timeoutMs).toBeGreaterThan(0);
      expect(mod.timeoutMs!).toBeGreaterThanOrEqual(4 * longest);
    });
  }
});
