/**
 * `git ls-files` over the lab checkout for the scanning tests, run with
 * `Bun.spawnSync`.
 *
 * Those tests list files while bun test is still collecting a file, where there
 * is no per-test timeout, and `Bun.$` (bun 1.3.14, macOS) sometimes never
 * resolved there on a loaded machine: the child had exited, the promise stayed
 * pending, and `bun test` sat at 0% CPU until killed (work-supabase-lab#373).
 * A synchronous spawn has no event-loop wakeup to lose.
 */
export function gitLsFiles(root: string, args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", root, "ls-files", ...args]);
  if (r.exitCode !== 0) throw new Error(`git ls-files ${args.join(" ")} exited ${r.exitCode}: ${r.stderr.toString()}`);
  return r.stdout.toString();
}
