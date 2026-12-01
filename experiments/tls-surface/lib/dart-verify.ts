/**
 * Pure half of TL07: which probes to run against which local server, and how
 * the Dart client's answers become report rows. The Dart side is
 * lib/dart-verify-probe.dart; the certificates are lib/localcerts.ts.
 */
import type { TestResult } from "../../../harness/src/types";
import type { CertName, CertSpec } from "./localcerts";

export type Mode = "strict" | "cb_false" | "cb_true";
export const MODES: Mode[] = ["strict", "cb_false", "cb_true"];

export interface CaseDef {
  id: string;
  cert: CertName;
  /** The name the client dials. `localhost` matches the leaf's SAN; `127.0.0.1` matches no SAN. */
  host: "localhost" | "127.0.0.1";
  trust: "ca" | "system";
  /** What a verifying client does with it. */
  expect: "connect" | "refuse";
}

/** Trust set = root A only (`SecurityContext(withTrustedRoots: false)`): the cases where exactly one thing is wrong. */
export const CUSTOM_ROOT_CASES: CaseDef[] = [
  { id: "valid", cert: "valid", host: "localhost", trust: "ca", expect: "connect" },
  { id: "expired", cert: "expired", host: "localhost", trust: "ca", expect: "refuse" },
  { id: "not_yet_valid", cert: "not_yet_valid", host: "localhost", trust: "ca", expect: "refuse" },
  { id: "wrong_host", cert: "wrong_host", host: "localhost", trust: "ca", expect: "refuse" },
  { id: "ip_no_san", cert: "valid", host: "127.0.0.1", trust: "ca", expect: "refuse" },
  { id: "untrusted_root", cert: "other_root", host: "localhost", trust: "ca", expect: "refuse" },
  { id: "self_signed", cert: "self_signed", host: "localhost", trust: "ca", expect: "refuse" },
];

/** The platform's own trust store (the default context), which holds neither test root. */
export const SYSTEM_ROOT_CASES: CaseDef[] = [
  { id: "untrusted_root", cert: "valid", host: "localhost", trust: "system", expect: "refuse" },
  { id: "self_signed", cert: "self_signed", host: "localhost", trust: "system", expect: "refuse" },
];

export interface Probe {
  key: string;
  url: string;
  trust: "ca" | "system";
  ca?: string;
  mode: Mode;
}

/** `<arm>/<case>/<mode>`; the arm keeps the same case id apart across trust sets. */
export function buildProbes(arm: string, cases: CaseDef[], ports: Record<CertName, number>, rootA: string): Probe[] {
  return cases.flatMap((c) =>
    MODES.map((mode) => ({
      key: `${arm}/${c.id}/${mode}`,
      url: `https://${c.host}:${ports[c.cert]}/`,
      trust: c.trust,
      ...(c.trust === "ca" ? { ca: rootA } : {}),
      mode,
    })),
  );
}

export interface DartCallback {
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  host: string;
  port: number;
}

export interface DartResult {
  key: string;
  connected: boolean;
  status?: number;
  errorType?: string;
  error?: string;
  callback: DartCallback | null;
}

export interface DartOutput {
  dart: string;
  os: string;
  results: DartResult[];
}

/** The probe prints one JSON object as its last line; a first-run banner or a warning before it is ignored. */
export function parseDartOutput(stdout: string): DartOutput | null {
  const line = stdout.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("{")).pop();
  if (!line) return null;
  try {
    const j = JSON.parse(line) as Partial<DartOutput>;
    return Array.isArray(j.results) ? { dart: String(j.dart ?? ""), os: String(j.os ?? ""), results: j.results } : null;
  } catch {
    return null;
  }
}

/** Dart's exception text wraps lines and tabs; compare the words, not the layout. */
export const normaliseError = (s: string): string => s.replace(/\s+/g, " ").trim();

const outcome = (r: DartResult | undefined): "connected" | "refused" | "missing" => (!r ? "missing" : r.connected ? "connected" : "refused");

/** One report row for one trust set. */
export function summariseArm(arm: string, title: string, cases: CaseDef[], specs: CertSpec[], out: DartOutput): TestResult {
  const by = new Map(out.results.map((r) => [r.key, r]));
  const cn = (c: CaseDef) => specs.find((s) => s.name === c.cert)?.cn ?? "";
  const m: Record<string, string | number> = { dart_version: out.dart.split(" (")[0] ?? out.dart, dart_os: out.os };
  const wrong: string[] = [];
  const errors = new Set<string>();
  let refused = 0;
  let leafSeen = 0;
  let overrideWorked = 0;
  for (const c of cases) {
    const strict = by.get(`${arm}/${c.id}/strict`);
    const cbFalse = by.get(`${arm}/${c.id}/cb_false`);
    const cbTrue = by.get(`${arm}/${c.id}/cb_true`);
    const got = outcome(strict);
    m[c.id] = got;
    m[`${c.id}_error`] = strict?.error ? normaliseError(strict.error) : "-";
    const cb = cbFalse?.callback;
    m[`${c.id}_cb_leaf`] = !cb ? "not called" : cb.subject.includes(cn(c)) ? "served leaf" : `other: ${cb.subject}`;
    m[`${c.id}_cb_true`] = outcome(cbTrue);
    if (got !== (c.expect === "connect" ? "connected" : "refused")) wrong.push(`${c.id}: ${got}, expected ${c.expect}`);
    if (c.expect === "refuse") {
      refused++;
      if (strict?.error) errors.add(normaliseError(strict.error));
      if (m[`${c.id}_cb_leaf`] === "served leaf") leafSeen++;
      if (outcome(cbTrue) === "connected") overrideWorked++;
    }
  }
  m.distinct_errors = errors.size;
  const first = [...errors][0];
  const detail =
    (wrong.length ? `UNEXPECTED: ${wrong.join("; ")}. ` : `${cases.length} of ${cases.length} cases as a verifying client behaves. `) +
    `${refused} refusals carried ${errors.size} distinct error text${errors.size === 1 ? "" : "s"}${first && errors.size === 1 ? `: "${first}"` : ""}; ` +
    `the callback received the served leaf in ${leafSeen} of ${refused}; returning true connected in ${overrideWorked} of ${refused}`;
  return {
    id: `TL07-${arm}`,
    title,
    status: wrong.length ? "fail" : "pass",
    detail,
    measurements: m,
    evidence: JSON.stringify(out.results.filter((r) => r.key.startsWith(`${arm}/`)), null, 1).slice(0, 12000),
  };
}
