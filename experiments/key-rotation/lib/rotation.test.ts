import { describe, expect, test } from "bun:test";
import { missingProbeFields, pgrstCode } from "./rotation";

const full = {
  pgrst_code: "",
  http_status: 200,
  cached_kids: ["k1"],
  hub_jwks_kids: ["k1", "k2"],
  key_status: "in_use",
};

describe("pgrstCode", () => {
  test("keeps the PostgREST code", () => {
    expect(pgrstCode({ status: 401, code: "PGRST301", text: "" })).toBe("PGRST301");
  });

  test("never falls back to the HTTP status", () => {
    expect(pgrstCode({ status: 401, text: "" })).toBe("");
    expect(pgrstCode({ status: 200, text: "" })).toBe("");
  });
});

describe("missingProbeFields", () => {
  test("a complete 2xx probe has nothing missing (no code expected on success)", () => {
    expect(missingProbeFields(full)).toEqual([]);
  });

  test("an error response without a PostgREST code is missing pgrst_code", () => {
    expect(missingProbeFields({ ...full, http_status: 401, pgrst_code: "" })).toEqual(["pgrst_code"]);
  });

  test("an error response with a code is complete", () => {
    expect(missingProbeFields({ ...full, http_status: 401, pgrst_code: "PGRST301" })).toEqual([]);
  });

  test("empty kid sets and an unknown key status are missing", () => {
    expect(
      missingProbeFields({ ...full, cached_kids: [], hub_jwks_kids: [], key_status: "not_found" }),
    ).toEqual(["cached_kids", "hub_jwks_kids", "key_status"]);
  });

  test("a probe that never ran (status -1) is missing pgrst_code", () => {
    expect(missingProbeFields({ ...full, http_status: -1, pgrst_code: "" })).toEqual(["pgrst_code"]);
  });
});
