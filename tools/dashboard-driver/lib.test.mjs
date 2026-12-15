import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  assertOwnerApproved, buildLocatorSpec, parseArgs, parseViewport, pickPageIndex,
  redactBody, selectVaultLogin, snippetIdFromUrl, stripQuery, vaultSearchUrl,
} from "./lib.mjs";

const driver = fileURLToPath(new URL("./driver.mjs", import.meta.url));

test("parseArgs: command, positionals, value and boolean flags", () => {
  const r = parseArgs(["click", "dashboard/org", "--role", "button", "--name=Manage", "--exact", "--nth", "2"]);
  assert.equal(r.cmd, "click");
  assert.deepEqual(r.positional, ["dashboard/org"]);
  assert.deepEqual(r.flags, { role: "button", name: "Manage", exact: true, nth: "2" });
});

test("parseArgs: a value flag without a value throws instead of eating the next flag", () => {
  assert.throws(() => parseArgs(["click", "x", "--text", "--exact"]), /--text needs a value/);
  assert.throws(() => parseArgs(["click", "x", "--text"]), /--text needs a value/);
});

test("parseArgs: -- ends flag parsing and --flag=false turns a boolean off", () => {
  const r = parseArgs(["text", "a", "--", "--not-a-flag", "--exact=false"]);
  assert.deepEqual(r.positional, ["a", "--not-a-flag", "--exact=false"]);
  assert.equal(parseArgs(["click", "--exact=false"]).flags.exact, false);
});

test("buildLocatorSpec: each strategy maps to one spec", () => {
  assert.deepEqual(buildLocatorSpec({ testid: "save" }), { kind: "testid", id: "save", pick: 0 });
  assert.deepEqual(buildLocatorSpec({ role: "button", name: "Manage", exact: true, nth: "1" }),
    { kind: "role", role: "button", name: "Manage", exact: true, pick: 1 });
  assert.deepEqual(buildLocatorSpec({ text: "Accept & Install", last: true }),
    { kind: "text", text: "Accept & Install", exact: false, pick: "last" });
  assert.deepEqual(buildLocatorSpec({ "button-containing": "Continue" }), { kind: "button", text: "Continue", pick: 0 });
  assert.deepEqual(buildLocatorSpec({ placeholder: "Search" }), { kind: "placeholder", text: "Search", pick: 0 });
});

test("buildLocatorSpec: rejects none, several, role without name, bad nth", () => {
  assert.throws(() => buildLocatorSpec({}), /needs one of/);
  assert.throws(() => buildLocatorSpec({ testid: "a", text: "b" }), /one selector strategy/);
  assert.throws(() => buildLocatorSpec({ role: "button" }), /--role needs --name/);
  assert.throws(() => buildLocatorSpec({ text: "x", nth: "-1" }), /non-negative/);
  assert.throws(() => buildLocatorSpec({ text: "x", nth: "abc" }), /non-negative/);
});

test("pickPageIndex: exactly one match, no silent fallback to tab 0", () => {
  const urls = ["https://vercel.com/a/integrations", "https://supabase.com/dashboard/org/x", "about:blank"];
  assert.equal(pickPageIndex(urls, "supabase.com"), 1);
  assert.throws(() => pickPageIndex(urls, "github.com"), /no tab matches/);
  assert.throws(() => pickPageIndex(urls, "s"), /3 tabs match|2 tabs match/);
  assert.throws(() => pickPageIndex(urls, ""), /required/);
});

test("parseViewport and stripQuery", () => {
  assert.deepEqual(parseViewport("1280x900"), { width: 1280, height: 900 });
  assert.throws(() => parseViewport("1280"), /must look like/);
  assert.equal(stripQuery("https://x.test/a/b?token=abc#frag"), "https://x.test/a/b");
});

test("redactBody masks JWTs, sbp_ tokens and long token runs, keeps short words", () => {
  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdefghijklmnopqrstuv";
  const out = redactBody(`{"a":"${jwt}","b":"sbp_0123456789abcdef","c":"${"x".repeat(45)}","ok":"status 500"}`);
  assert.equal(out.includes("eyJ"), false);
  assert.equal(out.includes("sbp_"), false);
  assert.equal(out.includes("xxxx"), false);
  assert.match(out, /status 500/);
});

test("assertOwnerApproved: refuses unless --owner-approved is exactly true", () => {
  assert.throws(() => assertOwnerApproved({}), /vault-fill refused/);
  assert.throws(() => assertOwnerApproved({ "owner-approved": false }), /vault-fill refused/);
  assert.doesNotThrow(() => assertOwnerApproved({ "owner-approved": true }));
});

test("selectVaultLogin: exact name, exactly one login, error carries counts only", () => {
  const body = { data: { data: [
    { name: "Site A", login: { username: "u1", password: "p1" } },
    { name: "Site A old", login: { username: "u2", password: "p2" } },
    { name: "Note", login: null },
  ] } };
  assert.deepEqual(selectVaultLogin(body, "Site A"), { username: "u1", password: "p1" });
  assert.throws(() => selectVaultLogin(body, "Site"), /found 0/);
  assert.throws(() => selectVaultLogin(body, "Note"), /found 0/);
  const dup = { data: { data: [body.data.data[0], body.data.data[0]] } };
  assert.throws(() => selectVaultLogin(dup, "Site A"), /found 2/);
  try { selectVaultLogin(dup, "Site A"); } catch (e) { assert.equal(/p1|u1/.test(e.message), false); }
  assert.throws(() => selectVaultLogin({}, "x"), /found 0/);
});

test("vaultSearchUrl: loopback only, name url-encoded", () => {
  assert.equal(vaultSearchUrl("A & B"), "http://127.0.0.1:8087/list/object/items?search=A%20%26%20B");
});

test("CLI: vault-fill without --owner-approved exits 2 before touching the vault or the browser", () => {
  const r = spawnSync("node", [driver, "vault-fill", "x", "--item", "Y", "--user-sel", "#u"], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /vault-fill refused/);
  assert.equal(r.stdout, "");
});

test("CLI: help prints usage, no browser needed", () => {
  const r = spawnSync("node", [driver, "help"], { encoding: "utf8", timeout: 10000 });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /vault-fill/);
});

test("snippetIdFromUrl: a saved snippet's id, null for /sql/new and other pages", () => {
  const id = "4ea2027f-118d-40db-a360-e96e9c4f9990";
  assert.equal(snippetIdFromUrl(`https://supabase.com/dashboard/project/abc/sql/${id}?x=1`), id);
  assert.equal(snippetIdFromUrl("https://supabase.com/dashboard/project/abc/sql/new"), null);
  assert.equal(snippetIdFromUrl("https://supabase.com/dashboard/project/abc/editor"), null);
});
