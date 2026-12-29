/**
 * No provenance wording in tracked text (work-supabase-lab#454).
 *
 * This repo is public. Prose that says the lab work was prepared for a sales
 * engagement or a prospect, quotes a per-prospect data size, or records what a
 * named account did or objected to leaks the business context even when no name
 * is present. identifiers.test.ts catches identifier SHAPES; nothing caught
 * these sentences until a leak review on 2026-12-29 found them at HEAD.
 *
 * The phrase list is narrow on purpose (each entry is a sentence shape from
 * that review). A hit is read, not bulk-allowlisted: a technical use goes in
 * ALLOW with a reason, a provenance sentence is rewritten generically.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { gitLsFiles } from "./git-ls";

const ROOT = resolve(import.meta.dir, "../..");

export const PHRASES: Record<string, RegExp> = {
  engagement: /\bengagements?\b/i,
  prospect: /\bprospects?\b/i,
  objection: /\bobjections?\b/i,
  "their data size": /\btheir \d+(?:\.\d+)? ?[TG]B\b/i,
  "account moved": /\b(?:large|big|one|an|the|another) accounts? (?:has |have |had )?(?:moved|left|churned)\b/i,
  "conversation prep": /\bconversation prep(?:aration)?\b/i,
};

/** `file` -> phrase names allowed there, with the reason. */
const ALLOW: Record<string, { phrases: string[]; why: string }> = {
  "AGENTS.md": { phrases: ["engagement"], why: "states the rule itself: nothing account- or engagement-specific in this repo" },
  "experiments/pdf-corpus-graph/supabase.tf": { phrases: ["engagement"], why: "comment saying the corpus is public documents, nothing engagement-specific" },
  // This file lists the phrases to look for.
  "harness/src/provenance.test.ts": { phrases: Object.keys(PHRASES), why: "defines and tests the phrase list" },
};

export function hits(rel: string, body: string): string[] {
  const allowed = new Set(ALLOW[rel]?.phrases ?? []);
  return Object.entries(PHRASES)
    .filter(([name, re]) => !allowed.has(name) && re.test(body))
    .map(([name]) => name);
}

describe("provenance phrases", () => {
  test("each phrase matches the wording it was written for", () => {
    const sample: Record<string, string> = {
      engagement: "prepared for this engagement",
      prospect: "a prospect asked",
      objection: "a live objection",
      "their data size": "their 4 TB database",
      "account moved": "at least one large account has moved off",
      "conversation prep": "conversation preparation",
    };
    for (const [name, s] of Object.entries(sample)) expect(PHRASES[name]!.test(s)).toBe(true);
  });
  test("technical wording does not match", () => {
    for (const s of ["a 4 TB database in the lab", "the project moved to Pro", "reengagements"]) expect(Object.values(PHRASES).some((re) => re.test(s))).toBe(false);
  });
  test("an allowlist entry is per file and per phrase", () => {
    expect(hits("AGENTS.md", "nothing engagement-specific")).toEqual([]);
    expect(hits("AGENTS.md", "a prospect")).toEqual(["prospect"]);
    expect(hits("README.md", "nothing engagement-specific")).toEqual(["engagement"]);
  });
  test("no tracked text file carries a provenance phrase", () => {
    const tracked = gitLsFiles(ROOT, ["--", "."]).split("\n").filter(Boolean);
    const untracked = gitLsFiles(ROOT, ["--others", "--exclude-standard", "--", "."]).split("\n").filter(Boolean);
    const found: Record<string, string[]> = {};
    for (const rel of new Set([...tracked, ...untracked])) {
      if (/node_modules\//.test(rel)) continue;
      const p = resolve(ROOT, rel);
      if (!existsSync(p) || !statSync(p).isFile()) continue;
      const buf = readFileSync(p);
      if (buf.includes(0)) continue;
      const h = hits(rel, buf.toString("utf8"));
      if (h.length) found[rel] = h;
    }
    expect(found).toEqual({});
  });
});
