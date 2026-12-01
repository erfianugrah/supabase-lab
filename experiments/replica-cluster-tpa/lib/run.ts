/**
 * What every RC module does first and last: check the Postgres trio is up,
 * and remove the PostgREST containers it started.
 */
import type { Ctx, TestResult } from "../../../harness/src/types";
import { clusterProblem, removeNode } from "./docker";
import { NODES, VERSIONS, rigOf, type Rig, type Version } from "./rig";

/** The rig, or the single skip row a module returns when it cannot run. */
export async function prepare(ctx: Ctx, id: string, title: string): Promise<{ rig: Rig } | { out: TestResult[] }> {
  const r = rigOf(ctx);
  if ("skip" in r) return { out: [{ id, title, status: "skip", detail: r.skip }] };
  const problem = await clusterProblem();
  if (problem) return { out: [{ id, title, status: "skip", detail: `Postgres trio not ready: ${problem}` }] };
  return { rig: r.rig };
}

/** Versions to run: all of them, or the comma list in `PVLAB_ENDPOINT_VERSIONS` (a smoke run). */
export function versionsOf(ctx: Ctx): Version[] {
  const want = (ctx.endpoints["versions"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return want.length ? VERSIONS.filter((v) => want.includes(v)) : [...VERSIONS];
}

export async function removeAll(v: Version): Promise<void> {
  for (const n of NODES) await removeNode(v, n);
}
