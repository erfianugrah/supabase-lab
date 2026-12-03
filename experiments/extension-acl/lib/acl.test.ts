import { createHmac } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { gqlFieldExists, gqlOutcome, grantorsOf, parseAcl, privsOf, shapeCell, shapeOf, signJwt, writeLetters } from "./acl";
import { wrote } from "./probes";

// An ACL as the 17.11.0.018 image printed it for public.spatial_ref_sys (2026-12-03).
const SRS =
  "{supabase_admin=arwdDxtm/supabase_admin,postgres=arwdDxtm/supabase_admin,anon=arwdDxtm/supabase_admin,authenticated=arwdDxtm/supabase_admin,service_role=arwdDxtm/supabase_admin,=r/supabase_admin}";
// The same table created in schema extensions.
const SRS_EXT = "{supabase_admin=arwdDxtm/supabase_admin,postgres=a*r*w*d*D*x*t*m*/supabase_admin,=r/supabase_admin}";

describe("parseAcl", () => {
  test("reads grantee, letters and grantor, PUBLIC for the empty name", () => {
    const e = parseAcl(SRS);
    expect(e).toHaveLength(6);
    expect(e[2]).toEqual({ grantee: "anon", privs: "arwdDxtm", withGrant: "", grantor: "supabase_admin" });
    expect(e[5]).toEqual({ grantee: "PUBLIC", privs: "r", withGrant: "", grantor: "supabase_admin" });
  });
  test("strips grant-option stars and records them", () => {
    const pg = parseAcl(SRS_EXT).find((x) => x.grantee === "postgres");
    expect(pg?.privs).toBe("arwdDxtm");
    expect(pg?.withGrant).toBe("arwdDxtm");
  });
  test("empty and null", () => {
    expect(parseAcl("{}")).toEqual([]);
    expect(parseAcl(null)).toEqual([]);
  });
});

describe("privsOf", () => {
  test("anon in public vs extensions", () => {
    expect(privsOf(SRS, "anon")).toBe("arwdDxtm");
    expect(privsOf(SRS_EXT, "anon")).toBe("none");
    expect(privsOf(SRS_EXT, "PUBLIC")).toBe("r");
  });
  test("a NULL acl is the owner-only default, not none", () => {
    expect(privsOf(null, "anon")).toBe("default");
  });
  test("writeLetters picks INSERT, UPDATE, DELETE only", () => {
    expect(writeLetters("arwdDxtm")).toBe("awd");
    expect(writeLetters("r")).toBe("");
    expect(writeLetters("Dxtm")).toBe("");
  });
  test("grantorsOf", () => {
    expect(grantorsOf(SRS)).toEqual(["supabase_admin"]);
    expect(grantorsOf("{postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres}")).toEqual(["postgres"]);
  });
});

describe("signJwt", () => {
  test("three parts, role claim, signature recomputes", () => {
    const t = signJwt("s3cret-s3cret-s3cret-s3cret-s3cret", "anon", 1_700_000_000);
    const [h, b, sig] = t.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
    const body = JSON.parse(Buffer.from(b!, "base64url").toString());
    expect(body.role).toBe("anon");
    expect(body.exp - body.iat).toBe(3600);
    expect(sig).toBe(createHmac("sha256", "s3cret-s3cret-s3cret-s3cret-s3cret").update(`${h}.${b}`).digest("base64url"));
  });
});

describe("response shapes", () => {
  test("a PostgREST error body", () => {
    const s = shapeOf(401, JSON.stringify({ code: "42501", message: "permission denied for table spatial_ref_sys", hint: "x" }));
    expect(shapeCell(s)).toBe("401 42501 permission denied for table spatial_ref_sys");
  });
  test("an array body counts rows", () => {
    expect(shapeCell(shapeOf(201, JSON.stringify([{ srid: 1 }])))).toBe("201 rows=1");
    expect(shapeCell(shapeOf(204, ""))).toContain("204");
  });
  test("a non-JSON body is kept short", () => {
    expect(shapeOf(502, "x".repeat(500)).message?.length).toBe(120);
  });
});

describe("graphql outcome", () => {
  test("affectedCount, edges, errors", () => {
    expect(gqlOutcome({ data: { insertIntospatial_ref_sysCollection: { affectedCount: 1 } } })).toBe("affectedCount=1");
    expect(gqlOutcome({ data: { spatial_ref_sysCollection: { edges: [] } } })).toBe("edges=0");
    expect(gqlOutcome({ data: null, errors: [{ message: 'Unknown field "x" on type Mutation' }] })).toBe('error: Unknown field "x" on type Mutation');
  });
  test("gqlFieldExists distinguishes an unknown field from a permission error", () => {
    expect(gqlFieldExists({ data: { a: {} } })).toBe(true);
    expect(gqlFieldExists({ errors: [{ message: 'Unknown field "a" on type Query' }] })).toBe(false);
    expect(gqlFieldExists({ errors: [{ message: "permission denied for table t" }] })).toBe(true);
  });
});

describe("wrote", () => {
  test("a write took effect", () => {
    expect(wrote("201 rows=1")).toBe(true);
    expect(wrote("200 rows=1")).toBe(true);
    expect(wrote("affectedCount=1")).toBe(true);
    expect(wrote("200 affectedCount=1")).toBe(true);
  });
  test("it did not", () => {
    expect(wrote("200 rows=0")).toBe(false);
    expect(wrote("401 42501 permission denied for table spatial_ref_sys")).toBe(false);
    expect(wrote("affectedCount=0")).toBe(false);
    expect(wrote("200 affectedCount=0")).toBe(false);
    expect(wrote("200 error: Unknown field")).toBe(false);
    expect(wrote(undefined)).toBe(false);
  });
});
