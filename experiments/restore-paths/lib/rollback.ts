/**
 * Pure pieces of RP05's rollback arms (#196): the stored `rollback` SQL that
 * records its own run, the label for the order a DELETE ?gte= ran several
 * stored rollbacks in, and the skip row for the git-connected arm.
 */
import type { TestResult } from "../../../harness/src/types";

/** Table the ordering arm's stored rollbacks write to; created by a migration below the cut. */
export const ORDER_LOG = "rp_order_log";

const IDENT = /^[a-z][a-z0-9_]*$/i;

/**
 * A stored rollback that records which step ran and changes nothing else, so
 * the log's `id` order is the order the route executed them in. Table and tag
 * are interpolated, so both must be plain identifiers.
 */
export function logRollbackSql(table: string, tag: string): string {
  if (!IDENT.test(table) || !IDENT.test(tag)) throw new Error(`logRollbackSql: not a plain identifier: ${JSON.stringify({ table, tag })}`);
  return `insert into public.${table}(step) values ('${tag}')`;
}

/** The ordering arm's log as a list, or null when the text is not a comma list of steps (a failed read). */
export function splitLog(text: string): string[] | null {
  if (text === "") return [];
  return /^[a-z0-9_]+(,[a-z0-9_]+)*$/i.test(text) ? text.split(",") : null;
}

export type OrderLabel = "reverse of apply order" | "apply order" | "none ran" | "partial" | "other" | "unreadable" | "n/a (fewer than two steps)";

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const isPrefix = (p: string[], of: string[]) => p.length > 0 && p.length < of.length && p.every((x, i) => x === of[i]);

/**
 * How the steps a DELETE ran line up with the order they were applied in.
 * `partial` is a strict prefix of either order (the run stopped early);
 * anything else that is not one of the two full orders is `other`.
 */
export function orderLabel(applied: string[], logged: string[] | null): OrderLabel {
  if (logged === null) return "unreadable";
  if (applied.length < 2) return "n/a (fewer than two steps)";
  if (logged.length === 0) return "none ran";
  const reverse = [...applied].reverse();
  if (same(logged, reverse)) return "reverse of apply order";
  if (same(logged, applied)) return "apply order";
  if (isPrefix(logged, reverse) || isPrefix(logged, applied)) return "partial";
  return "other";
}

/** `a=true,b=false`: one cell for several existence checks. */
export function flagsLine(pairs: [string, string][]): string {
  return pairs.map(([k, v]) => `${k}=${v}`).join(",");
}

/**
 * The git-connected preview branch arm, recorded as a skip. The lab's
 * throwaway projects are created through the Management API and the GitHub
 * connection that makes a branch git-connected is dashboard-only (the
 * github-branching module reads it back with `GET /v2/organizations/{slug}/
 * integrations/github/connections` and could not create it), so this module
 * cannot produce the branch.
 */
export function gitBranchSkipped(): TestResult {
  return {
    id: "RP05k",
    title: "DELETE ?gte= on a git-connected preview branch",
    status: "skip",
    detail:
      "not run: a git-connected branch needs a project connected to a GitHub repository, and that connection is dashboard-only (no Management API or provider route to create it; github-branching reads it back, it did not make it), so a project this module creates cannot have one. Needs an owner-connected project and a pull request; see github-branching.",
  };
}
