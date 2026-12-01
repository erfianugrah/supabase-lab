/**
 * The browser half of SD13: Studio's Database Connections page in headless
 * Chromium, as one JSON line on stdout. Run as a subprocess by SD13 (the
 * compiled pvlab binary cannot bundle Playwright):
 *
 *   SPEC_B64=<base64 json> bun browser/connections.ts
 *
 * spec: { origin, authorization, project, targets: [{key, pid, role, action}],
 * shotDir }. The credentials travel in the environment, not argv, and the
 * Authorization header is attached only to requests for `origin`; every other
 * origin is aborted, so nothing leaves the machine.
 *
 * What it does, in order:
 *   1. opens the page with no query string and lists which seeded pids have a
 *      row (the page's default role filter is anon, authenticated, postgres);
 *   2. reopens it with `roles=` naming all three owners and lists them again;
 *   3. pauses live mode and, per target, opens the row menu and reads whether
 *      "Cancel query" and "Terminate session" are enabled; an enabled item for
 *      the target's action is clicked (terminate through its confirm dialog);
 *   4. returns every POST the page made to the pg-meta query proxy with its
 *      status and the start of its body, so the module can classify the SQL.
 *
 * The selectors come from the pinned Studio source (components/interfaces/
 * Observability/DatabaseConnections/ActivityRow.tsx: `tr[id=<pid>]`, a
 * "More actions" button, `menuitem`s with the two labels, Radix `aria-disabled`
 * / `data-disabled`), not from a run against the image the stack uses. A step
 * that cannot find its element records a note and carries on.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Locator, type Request } from "playwright";

interface Target {
  key: string;
  pid: number;
  role: string;
  action: "cancel" | "terminate";
}
interface Spec {
  origin: string;
  authorization: string;
  project: string;
  targets: Target[];
  shotDir?: string;
}
type MenuState = "enabled" | "disabled" | "absent";

const spec: Spec = JSON.parse(Buffer.from(process.env.SPEC_B64 ?? "", "base64").toString("utf8"));
const PG_META_QUERY = /\/pg-meta\/[^/]+\/query/;
const base = `${spec.origin}/project/${spec.project}/observability/connections`;
const pids = spec.targets.map((t) => t.pid);

const out = {
  version: "",
  page: { url: base, reached: false, title: "", h1: null as string | null, bodyStart: "", note: "" },
  defaultVisible: [] as number[],
  rolesVisible: [] as number[],
  targets: {} as Record<string, { found: boolean; cancel: MenuState; terminate: MenuState; clicked: "cancel" | "terminate" | null; note: string }>,
  requests: [] as { sql: string; status: number; body: string }[],
  shot: "",
};

const browser = await chromium.launch({ headless: true });
out.version = `Chromium ${browser.version()}`;
try {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  // Credentials only to the gateway; everything else (telemetry, fonts, CDNs) is refused.
  await context.route(
    (u) => u.origin !== spec.origin,
    (r) => r.abort(),
  );
  await context.route(
    (u) => u.origin === spec.origin,
    (r) => r.continue({ headers: { ...r.request().headers(), authorization: spec.authorization } }),
  );
  const page = await context.newPage();

  const entries = new Map<Request, { sql: string; status: number; body: string }>();
  page.on("request", (r) => {
    if (r.method() !== "POST" || !PG_META_QUERY.test(r.url())) return;
    let sql = "";
    try {
      sql = String((JSON.parse(r.postData() ?? "{}") as { query?: unknown }).query ?? "");
    } catch {
      sql = r.postData() ?? "";
    }
    const e = { sql: sql.slice(0, 3000), status: 0, body: "" };
    entries.set(r, e);
    out.requests.push(e);
  });
  page.on("response", async (resp) => {
    const e = entries.get(resp.request());
    if (!e) return;
    e.status = resp.status();
    e.body = (await resp.text().catch(() => "")).slice(0, 500);
  });

  const visiblePids = async (): Promise<number[]> => {
    const ids = await page.$$eval("tbody tr[id]", (rows) => rows.map((r) => r.id));
    return ids.map(Number).filter((n) => pids.includes(n));
  };

  const open = async (url: string): Promise<boolean> => {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch((e) => {
      out.page.note = `navigation: ${String(e).slice(0, 160)}`;
      return null;
    });
    if (resp) out.page.url = url;
    const heading = page.locator("h1", { hasText: "Database Connections" }).first();
    const reached = await heading.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    out.page.title = await page.title().catch(() => "");
    out.page.h1 = reached ? ((await heading.textContent().catch(() => null))?.trim() ?? null) : null;
    if (!reached) {
      out.page.bodyStart = ((await page.locator("body").innerText({ timeout: 3_000 }).catch(() => "")) || "").replace(/\s+/g, " ").slice(0, 300);
      if (resp && !out.page.note) out.page.note = `HTTP ${resp.status()}, heading not found`;
      return false;
    }
    // Rows arrive with the first activity query; give it a moment, never wait for network idle (live mode polls every 3 s).
    await page.locator("tbody tr[id]").first().waitFor({ timeout: 15_000 }).catch(() => undefined);
    await page.waitForTimeout(1_500);
    return true;
  };

  out.page.reached = await open(base);
  if (out.page.reached) {
    out.defaultVisible = await visiblePids();
    const withRoles = `${base}?roles=postgres,authenticator,supabase_admin`;
    if (await open(withRoles)) {
      out.rolesVisible = await visiblePids();
      const pause = page.getByRole("button", { name: /^Pause$/ });
      if ((await pause.count()) > 0) await pause.first().click().catch(() => undefined);
      if (spec.shotDir) {
        mkdirSync(spec.shotDir, { recursive: true });
        out.shot = join(spec.shotDir, "sd13-connections.png");
        await page.screenshot({ path: out.shot }).catch(() => {
          out.shot = "";
        });
      }

      const state = async (item: Locator): Promise<MenuState> => {
        if ((await item.count()) === 0) return "absent";
        const first = item.first();
        return (await first.getAttribute("aria-disabled")) === "true" || (await first.getAttribute("data-disabled")) !== null ? "disabled" : "enabled";
      };

      for (const t of spec.targets) {
        const rec = { found: false, cancel: "absent" as MenuState, terminate: "absent" as MenuState, clicked: null as "cancel" | "terminate" | null, note: "" };
        out.targets[t.key] = rec;
        try {
          const row = page.locator(`tr[id="${t.pid}"]`).first();
          if ((await row.count()) === 0) {
            rec.note = "no row for this pid";
            continue;
          }
          rec.found = true;
          await row.getByRole("button", { name: "More actions" }).click({ timeout: 5_000 });
          // The menu that just opened (Radix renders one at a time, in a portal); the whole page if no menu role is found.
          const menus = page.getByRole("menu");
          const items = ((await menus.count()) > 0 ? menus.last() : page).getByRole("menuitem");
          const cancel = items.filter({ hasText: "Cancel query" });
          const terminate = items.filter({ hasText: "Terminate session" });
          await cancel.first().waitFor({ timeout: 3_000 }).catch(() => undefined);
          rec.cancel = await state(cancel);
          rec.terminate = await state(terminate);
          const want = t.action === "cancel" ? rec.cancel : rec.terminate;
          if (want === "enabled") {
            const sent = page.waitForResponse((r) => PG_META_QUERY.test(r.url()) && new RegExp(`pg_${t.action}_backend`).test(r.request().postData() ?? ""), { timeout: 15_000 }).catch(() => null);
            await (t.action === "cancel" ? cancel : terminate).first().click({ timeout: 5_000 });
            if (t.action === "terminate") {
              const dialog = page.getByRole("alertdialog");
              await dialog.waitFor({ timeout: 5_000 });
              await dialog.getByRole("button", { name: "Terminate", exact: true }).click({ timeout: 5_000 });
            }
            rec.clicked = t.action;
            if (!(await sent)) rec.note = "clicked, but no matching request was seen within 15 s";
          }
        } catch (e) {
          rec.note = `${rec.note} ${String(e).split("\n")[0]?.slice(0, 160) ?? ""}`.trim();
        } finally {
          await page.keyboard.press("Escape").catch(() => undefined);
        }
      }
      await page.waitForTimeout(1_000);
    }
  }
} catch (e) {
  out.page.note = `${out.page.note} driver: ${String(e).split("\n")[0]?.slice(0, 200) ?? ""}`.trim();
} finally {
  await browser.close();
}
console.log(`RESULT:${JSON.stringify(out)}`);
