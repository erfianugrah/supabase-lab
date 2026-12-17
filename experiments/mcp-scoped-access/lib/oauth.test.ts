import { describe, expect, test } from "bun:test";
import { mkdtempSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeUrl, loadStore, missing, pkce, refreshKey, saveStore, setKeys } from "./oauth.js";
import { createHash } from "node:crypto";

const tmp = () => join(mkdtempSync(join(tmpdir(), "msa-")), "oauth.env");

describe("oauth store", () => {
  test("round-trips keys, writes mode 0600 and a .local-only marker", () => {
    const p = tmp();
    saveStore({ PVLAB_MCPOA_CLIENT_ID: "cid", PVLAB_MCPOA_OWNER_REFRESH: "r1" }, p);
    expect(loadStore(p)).toEqual({ PVLAB_MCPOA_CLIENT_ID: "cid", PVLAB_MCPOA_OWNER_REFRESH: "r1" });
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(p, "..", ".local-only"), "utf8")).toContain("card: work-supabase-lab#404");
  });
  test("setKeys merges, and an empty value removes the key (rotation replaces, down clears)", () => {
    const p = tmp();
    saveStore({ A: "1", B: "2" }, p);
    setKeys({ B: "3", C: "4" }, p);
    expect(loadStore(p)).toEqual({ A: "1", B: "3", C: "4" });
    setKeys({ A: "" }, p);
    expect(loadStore(p)).toEqual({ B: "3", C: "4" });
  });
  test("missing() names what the sitting has not supplied", () => {
    const p = tmp();
    saveStore({ PVLAB_MCPOA_CLIENT_ID: "x", PVLAB_MCPOA_CLIENT_SECRET: "y", [refreshKey("owner")]: "r" }, p);
    expect(missing(["owner"], [], p)).toBe("");
    const m = missing(["owner", "dev"], ["a"], p);
    expect(m).toContain("PVLAB_MCPOA_DEV_REFRESH");
    expect(m).toContain("project A");
    expect(m).not.toContain("OWNER");
  });
});

describe("pkce and authorize url", () => {
  test("challenge is the S256 of the verifier", () => {
    const { verifier, challenge } = pkce();
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
  });
  test("authorize url carries PKCE, state, scope and org", () => {
    const u = new URL(authorizeUrl({ clientId: "c", challenge: "ch", state: "s", scope: "projects:read database:read", org: "o" }));
    expect(u.pathname).toBe("/v1/oauth/authorize");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("scope")).toBe("projects:read database:read");
    expect(u.searchParams.get("organization_slug")).toBe("o");
    expect(u.searchParams.get("redirect_uri")).toBe("http://localhost:54321/callback");
  });
});
