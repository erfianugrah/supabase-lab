import { describe, expect, test } from "bun:test";
import { CUSTOM_ROOT_CASES, SYSTEM_ROOT_CASES, buildProbes, normaliseError, parseDartOutput, summariseArm, type DartOutput, type DartResult } from "./dart-verify";
import { certSpecs, type CertName } from "./localcerts";

// The refusal text of Dart 3.14.1 on macOS arm64, 2026-12-01, as the probe
// printed it (a newline and tab inside the parentheses).
const REFUSAL = "HandshakeException: Handshake error in client (OS Error: \n\tCERTIFICATE_VERIFY_FAILED: application verification failure(handshake.cc:319))";
const SPECS = certSpecs(new Date("2026-12-01T00:00:00Z"));
const ports = { valid: 1, expired: 2, not_yet_valid: 3, wrong_host: 4, other_root: 5, self_signed: 6 } as Record<CertName, number>;

describe("buildProbes", () => {
  const probes = buildProbes("custom-roots", CUSTOM_ROOT_CASES, ports, "/x/ca.pem");
  test("every case under all three modes, keyed by arm/case/mode", () => {
    expect(probes).toHaveLength(CUSTOM_ROOT_CASES.length * 3);
    expect(probes.map((p) => p.key).slice(0, 3)).toEqual(["custom-roots/valid/strict", "custom-roots/valid/cb_false", "custom-roots/valid/cb_true"]);
  });
  test("the name dialled and the port follow the case", () => {
    expect(probes.find((p) => p.key === "custom-roots/ip_no_san/strict")?.url).toBe("https://127.0.0.1:1/");
    expect(probes.find((p) => p.key === "custom-roots/expired/strict")?.url).toBe("https://localhost:2/");
    expect(probes.find((p) => p.key === "custom-roots/untrusted_root/strict")?.url).toBe("https://localhost:5/");
  });
  test("the system arm carries no CA file", () => {
    const sys = buildProbes("system-roots", SYSTEM_ROOT_CASES, ports, "/x/ca.pem");
    expect(sys.every((p) => p.trust === "system" && p.ca === undefined)).toBe(true);
    expect(probes.every((p) => p.trust === "ca" && p.ca === "/x/ca.pem")).toBe(true);
  });
});

describe("parseDartOutput", () => {
  test("takes the last JSON line and ignores a banner before it", () => {
    const out = parseDartOutput(`Building package executable...\n{"dart":"3.14.1 (stable)","os":"macos","results":[{"key":"a/b/strict","connected":true,"callback":null}]}\n`);
    expect(out?.os).toBe("macos");
    expect(out?.results).toHaveLength(1);
  });
  test("null for no JSON, broken JSON, or JSON without results", () => {
    expect(parseDartOutput("")).toBeNull();
    expect(parseDartOutput("{nope")).toBeNull();
    expect(parseDartOutput('{"dart":"x"}')).toBeNull();
  });
});

describe("normaliseError", () => {
  test("collapses the wrapped line and the tab", () => {
    expect(normaliseError(REFUSAL)).toBe("HandshakeException: Handshake error in client (OS Error: CERTIFICATE_VERIFY_FAILED: application verification failure(handshake.cc:319))");
  });
});

/** A Dart answer for the custom-roots arm: refuse everything but `valid`, hand the callback the served leaf. */
function fixture(overrides: Record<string, Partial<DartResult>> = {}): DartOutput {
  const results: DartResult[] = [];
  for (const c of CUSTOM_ROOT_CASES) {
    const cn = SPECS.find((s) => s.name === c.cert)!.cn;
    for (const mode of ["strict", "cb_false", "cb_true"] as const) {
      const key = `custom-roots/${c.id}/${mode}`;
      const ok = c.expect === "connect" || mode === "cb_true";
      const cb = c.expect === "refuse" && mode !== "strict" ? { subject: `/CN=${cn}`, issuer: "/CN=tl07 root a", notBefore: "", notAfter: "", host: "localhost", port: 1 } : null;
      results.push({ key, connected: ok, ...(ok ? { status: 200 } : { errorType: "HandshakeException", error: REFUSAL }), callback: cb, ...overrides[key] });
    }
  }
  return { dart: "3.14.1 (stable) (Tue Nov 17 00:01:24 2026 -0800) on \"macos_arm64\"", os: "macos", results };
}

describe("summariseArm", () => {
  test("six refusals with one identical text: pass, distinct_errors 1, leaf seen, override works", () => {
    const r = summariseArm("custom-roots", "t", CUSTOM_ROOT_CASES, SPECS, fixture());
    expect(r.status).toBe("pass");
    expect(r.id).toBe("TL07-custom-roots");
    expect(r.measurements?.valid).toBe("connected");
    expect(r.measurements?.expired).toBe("refused");
    expect(r.measurements?.distinct_errors).toBe(1);
    expect(r.measurements?.expired_error).toBe(normaliseError(REFUSAL));
    expect(r.measurements?.valid_error).toBe("-");
    expect(r.measurements?.expired_cb_leaf).toBe("served leaf");
    expect(r.measurements?.valid_cb_leaf).toBe("not called");
    expect(r.measurements?.expired_cb_true).toBe("connected");
    expect(r.measurements?.dart_version).toBe("3.14.1");
    expect(r.detail).toContain("6 refusals carried 1 distinct error text");
    expect(r.detail).toContain("the callback received the served leaf in 6 of 6");
    expect(r.detail).toContain("returning true connected in 6 of 6");
  });
  test("a bad certificate that connects without a callback is a fail, named in the detail", () => {
    const r = summariseArm("custom-roots", "t", CUSTOM_ROOT_CASES, SPECS, fixture({ "custom-roots/expired/strict": { connected: true, status: 200, error: undefined } }));
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("expired: connected, expected refuse");
  });
  test("a valid certificate that is refused is a fail", () => {
    const r = summariseArm("custom-roots", "t", CUSTOM_ROOT_CASES, SPECS, fixture({ "custom-roots/valid/strict": { connected: false, errorType: "HandshakeException", error: REFUSAL } }));
    expect(r.status).toBe("fail");
    expect(r.detail).toContain("valid: refused, expected connect");
  });
  test("different texts per cause are counted, and a callback handed another leaf is named", () => {
    const r = summariseArm(
      "custom-roots",
      "t",
      CUSTOM_ROOT_CASES,
      SPECS,
      fixture({
        "custom-roots/expired/strict": { error: "HandshakeException: certificate has expired" },
        "custom-roots/self_signed/cb_false": { callback: { subject: "/CN=somebody else", issuer: "", notBefore: "", notAfter: "", host: "localhost", port: 1 } },
      }),
    );
    expect(r.measurements?.distinct_errors).toBe(2);
    expect(r.measurements?.self_signed_cb_leaf).toBe("other: /CN=somebody else");
    expect(r.detail).toContain("the callback received the served leaf in 5 of 6");
    expect(r.detail).not.toContain("distinct error text:");
  });
  test("a probe missing from the output is reported, not skipped", () => {
    const out = fixture();
    out.results = out.results.filter((r) => r.key !== "custom-roots/wrong_host/strict");
    const r = summariseArm("custom-roots", "t", CUSTOM_ROOT_CASES, SPECS, out);
    expect(r.measurements?.wrong_host).toBe("missing");
    expect(r.status).toBe("fail");
  });
});
