#!/usr/bin/env node
// Drives a logged-in Chrome over CDP (playwright-core on Node; Bun's WebSocket times out on
// connectOverCDP). See README.md. The user logs in; vault-fill is the owner-approved exception.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  assertOwnerApproved, buildLocatorSpec, parseArgs, parseViewport, pickPageIndex,
  redactBody, selectVaultLogin, snippetIdFromUrl, stripQuery, vaultSearchUrl,
} from "./lib.mjs";

const USAGE = `usage: node driver.mjs [--port 9333] <command> ...
  pages
  shot <urlsub> <png> [--full]
  text <urlsub> [--regex RE] [--max 4000]
  inv <urlsub>
  goto <urlsub> <url>
  viewport <urlsub> <WxH>
  click <urlsub> (--testid ID | --role ROLE --name NAME [--exact] | --text T [--exact]
                  | --placeholder P | --button-containing T) [--nth N | --last]
                 [--capture-writes [--capture-body] [--settle 6000]] [--timeout 10000]
  sql-snippet <urlsub> --name NAME --file SQL   (new private Supabase SQL editor snippet)
  vault-fill <urlsub> --item NAME --user-sel CSS [--pass-sel CSS] [--submit-sel CSS] --owner-approved`;

function fail(msg, code = 2) { console.error(msg); process.exit(code); }

let parsed;
try { parsed = parseArgs(process.argv.slice(2)); } catch (e) { fail(e.message); }
const { cmd, positional, flags } = parsed;
if (!cmd || cmd === "help") { console.log(USAGE); process.exit(cmd ? 0 : 2); }

// Gate before any network, vault or browser access.
if (cmd === "vault-fill") { try { assertOwnerApproved(flags); } catch (e) { fail(e.message); } }

const port = Number(flags.port || process.env.CDP_PORT || 9333);
const timeout = Number(flags.timeout || 10000);
const { chromium } = await import("playwright-core");
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const ctx = browser.contexts()[0]; // the persistent profile; never new_context()
const pages = ctx.pages();
const pick = (sub) => pages[pickPageIndex(pages.map((p) => p.url()), sub)];

function locate(page, spec) {
  let loc;
  if (spec.kind === "testid") loc = page.getByTestId(spec.id);
  else if (spec.kind === "role") loc = page.getByRole(spec.role, { name: spec.name, exact: spec.exact });
  else if (spec.kind === "text") loc = page.getByText(spec.text, { exact: spec.exact });
  else if (spec.kind === "placeholder") loc = page.locator(`input[placeholder="${spec.text}"], input[aria-label="${spec.text}"], input[name="${spec.text}"]`);
  else loc = page.locator("button", { hasText: spec.text });
  return spec.pick === "last" ? loc.last() : loc.nth(spec.pick);
}

// New private SQL editor snippet: the Management API's /v1/snippets is read-only, so the
// dashboard is the only way in. Prints "<id>\t<name>"; throws unless both the save and the rename
// return PUT .../content 200. Verify the set with the kit's snippets-check.ts afterwards.
async function addSqlSnippet(page) {
  if (!flags.name || !flags.file) fail("sql-snippet <urlsub> --name NAME --file SQL");
  const sql = readFileSync(flags.file, "utf8").trimEnd();
  const puts = [];
  page.on("response", (r) => {
    if (r.request().method() === "PUT" && /\/platform\/projects\/[^/]+\/content$/.test(stripQuery(r.url()))) puts.push(r.status());
  });
  const waitPut = async (n, what) => {
    for (let i = 0; i < 40 && puts.length < n; i++) await page.waitForTimeout(250);
    if (puts[n - 1] !== 200) throw new Error(`${what}: no PUT content 200 (saw ${puts.join(",") || "none"})`);
  };
  await page.keyboard.press("Escape");
  const before = snippetIdFromUrl(page.url());
  // "+" opens a menu (snippet, logs query, folder). Skip the menu pick and the typing below lands in
  // the snippet already open and saves over it (2026-12-15: six adds overwrote one snippet).
  await page.getByTestId("sql-editor-new-query-button").click({ timeout });
  await page.getByText("Create a new snippet", { exact: true }).click({ timeout });
  await page.waitForURL((u) => { const id = snippetIdFromUrl(u.toString()); return id !== null && id !== before; }, { timeout });
  const id = snippetIdFromUrl(page.url());
  await page.waitForTimeout(1500);
  if (snippetIdFromUrl(page.url()) !== id) throw new Error(`snippet ${id} closed before typing (now ${stripQuery(page.url())})`);
  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.press("Meta+a");
  await page.keyboard.press("Delete");
  await page.keyboard.insertText(sql); // insertText, not type(): no auto-closed brackets or quotes
  await page.getByTestId("sql-save-button").click({ timeout });
  await waitPut(1, "save");
  // Rename from the sidebar list (left column, below the tab strip). Exactly one "Untitled query"
  // there, or stop: with two, a rename can land on an older snippet and shift every later name.
  const expand = page.getByRole("button", { name: "Expand sidebar" });
  if (await expand.count()) { await expand.click(); await page.waitForTimeout(800); }
  const hits = page.getByText("Untitled query", { exact: true });
  const inSidebar = [];
  for (let i = 0; i < (await hits.count()); i++) {
    const bb = await hits.nth(i).boundingBox();
    if (bb && bb.x < 300 && bb.y > 150) inSidebar.push(hits.nth(i));
  }
  if (inSidebar.length !== 1) throw new Error(`saved ${id} but found ${inSidebar.length} "Untitled query" entries in the sidebar; rename it by hand`);
  await inSidebar[0].click({ button: "right" });
  await page.getByText("Rename query", { exact: true }).click({ timeout });
  await page.getByRole("dialog").locator("input").first().fill(flags.name);
  await page.getByRole("dialog").getByRole("button", { name: "Rename query", exact: true }).click({ timeout });
  await waitPut(2, "rename");
  console.log(`${id}\t${flags.name}`);
}

let code = 0;
try {
  if (cmd === "pages") {
    pages.forEach((p, i) => console.log(`${i}\t${stripQuery(p.url())}`));
  } else if (cmd === "shot") {
    const [sub, png] = positional;
    if (!png) fail("shot <urlsub> <png>");
    mkdirSync(dirname(png), { recursive: true });
    await pick(sub).screenshot({ path: png, fullPage: flags.full === true });
    console.log("saved", png); // then READ the image
  } else if (cmd === "text") {
    const page = pick(positional[0]);
    let t = await page.innerText("body");
    if (flags.regex) {
      const re = new RegExp(flags.regex, "i");
      t = t.split("\n").filter((l) => re.test(l)).join("\n");
    }
    console.log(t.slice(0, Number(flags.max || 4000)));
  } else if (cmd === "inv") {
    const items = await pick(positional[0]).$$eval("a[href],button,[data-testid],input,select", (els) =>
      els.filter((e) => e.offsetParent !== null).slice(0, 150).map((e) => {
        const label = (e.innerText || e.getAttribute("aria-label") || e.getAttribute("name") || "").trim().slice(0, 60);
        return `${e.tagName.toLowerCase()} ${e.getAttribute("data-testid") || ""} | ${label} | ${(e.getAttribute("href") || "").replace(/[?#].*$/, "")}`;
      }));
    console.log(items.join("\n"));
  } else if (cmd === "goto") {
    const [sub, url] = positional;
    if (!url) fail("goto <urlsub> <url>");
    const page = pick(sub);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    console.log(stripQuery(page.url()));
  } else if (cmd === "viewport") {
    // The Vercel installation page hides its Settings tab (and Delete Supabase) at 844 px wide.
    const page = pick(positional[0]);
    await page.setViewportSize(parseViewport(positional[1]));
    console.log("viewport", positional[1]);
  } else if (cmd === "click") {
    const page = pick(positional[0]);
    const spec = buildLocatorSpec(flags);
    const seen = [];
    if (flags["capture-writes"] === true) {
      page.on("response", async (r) => {
        if (r.request().method() === "GET" || !/supabase|vercel/.test(r.url())) return;
        let body = "";
        if (flags["capture-body"] === true) { try { body = " " + redactBody((await r.text()).slice(0, 600)); } catch {} }
        seen.push(`${r.request().method()} ${stripQuery(r.url())} -> ${r.status()}${body}`);
      });
    }
    console.log("matches", await locate(page, { ...spec, pick: 0 }).count());
    await locate(page, spec).click({ timeout });
    if (flags["capture-writes"] === true) {
      await page.waitForTimeout(Number(flags.settle || 6000));
      console.log(seen.join("\n") || "no non-GET responses seen");
    } else await page.waitForTimeout(800);
    console.log("clicked", spec.kind, "->", stripQuery(page.url()));
  } else if (cmd === "sql-snippet") {
    await addSqlSnippet(pick(positional[0]));
  } else if (cmd === "vault-fill") {
    const [sub] = positional;
    if (!flags.item || !flags["user-sel"]) fail("vault-fill needs --item and --user-sel");
    const page = pick(sub);
    const res = await fetch(vaultSearchUrl(flags.item, Number(flags["vault-port"] || 8087)));
    const { username, password } = selectVaultLogin(await res.json(), flags.item);
    await page.fill(flags["user-sel"], username);
    let filled = 1;
    if (flags["pass-sel"]) { await page.fill(flags["pass-sel"], password); filled++; }
    if (flags["submit-sel"]) { await page.click(flags["submit-sel"]); await page.waitForTimeout(4000); }
    console.log(`filled ${filled} field(s); now at ${stripQuery(page.url())}`); // values are never printed
  } else fail(`unknown command: ${cmd}\n${USAGE}`);
} catch (e) {
  console.error(`${cmd} failed: ${String(e.message).split("\n")[0]}`);
  code = 1;
} finally {
  await browser.close();
}
process.exit(code);
