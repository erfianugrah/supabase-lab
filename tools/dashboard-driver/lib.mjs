// Pure helpers for driver.mjs: no I/O, no playwright import, so `node --test` runs without browsers.

/** Flags that never take a value. Everything else is `--name value` or `--name=value`. */
export const BOOLEAN_FLAGS = new Set([
  "exact",
  "last",
  "full",
  "owner-approved",
  "capture-writes",
  "capture-body",
  "json",
]);

/**
 * argv (without node and script) -> { cmd, positional, flags }.
 * `--` ends flag parsing. A value flag with no value throws instead of swallowing the next flag.
 */
export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  let rest = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (rest || !a.startsWith("--") || a === "--") {
      if (!rest && a === "--") { rest = true; continue; }
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (!name) throw new Error(`bad flag: ${a}`);
    if (BOOLEAN_FLAGS.has(name)) {
      flags[name] = eq === -1 ? true : a.slice(eq + 1) !== "false";
      continue;
    }
    let value;
    if (eq !== -1) value = a.slice(eq + 1);
    else {
      value = argv[i + 1];
      if (value === undefined || (value.startsWith("--") && value !== "--")) throw new Error(`--${name} needs a value`);
      i++;
    }
    flags[name] = value;
  }
  const [cmd, ...args] = positional;
  return { cmd, positional: args, flags };
}

/**
 * Choose which element to click from the flags. Exactly one strategy is allowed, in the order the
 * driving-browsers rule prefers: testid > role+name > text. Returns a plain spec that driver.mjs maps
 * to Playwright locators.
 */
export function buildLocatorSpec(flags) {
  const strategies = [];
  if (flags.testid !== undefined) strategies.push({ kind: "testid", id: flags.testid });
  if (flags.role !== undefined) {
    if (flags.name === undefined) throw new Error("--role needs --name");
    strategies.push({ kind: "role", role: flags.role, name: flags.name, exact: flags.exact === true });
  }
  if (flags.text !== undefined) strategies.push({ kind: "text", text: flags.text, exact: flags.exact === true });
  if (flags.placeholder !== undefined) strategies.push({ kind: "placeholder", text: flags.placeholder });
  if (flags["button-containing"] !== undefined) strategies.push({ kind: "button", text: flags["button-containing"] });
  if (strategies.length === 0) {
    throw new Error("click needs one of --testid, --role + --name, --text, --placeholder, --button-containing");
  }
  if (strategies.length > 1) {
    throw new Error(`click takes one selector strategy, got ${strategies.map((s) => s.kind).join(" + ")}`);
  }
  const spec = strategies[0];
  if (flags.last === true) spec.pick = "last";
  else if (flags.nth !== undefined) {
    const n = Number(flags.nth);
    if (!Number.isInteger(n) || n < 0) throw new Error(`--nth must be a non-negative integer, got ${flags.nth}`);
    spec.pick = n;
  } else spec.pick = 0;
  return spec;
}

/** Index of the single tab whose URL contains `sub`; throws on zero or several (no silent fallback to tab 0). */
export function pickPageIndex(urls, sub) {
  if (!sub) throw new Error("a url substring is required");
  const hits = urls.flatMap((u, i) => (u.includes(sub) ? [i] : []));
  if (hits.length === 0) throw new Error(`no tab matches "${sub}" (open tabs: ${urls.length})`);
  if (hits.length > 1) throw new Error(`${hits.length} tabs match "${sub}"; use a longer substring`);
  return hits[0];
}

/** "844x900" -> { width, height } */
export function parseViewport(s) {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(s ?? "");
  if (!m) throw new Error(`viewport must look like 1280x900, got "${s}"`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/** URL without query string or fragment: dashboards put ids and tokens there. */
export function stripQuery(url) {
  return url.replace(/[?#].*$/, "");
}

/**
 * Snippet id from a Supabase SQL editor URL (/project/<ref>/sql/<uuid>), or null for /sql/new and
 * anything else. A new snippet passes through /sql/new and can bounce back to it, so a caller
 * waits for a real id that differs from the one open before.
 */
export function snippetIdFromUrl(url) {
  const m = stripQuery(url).match(/\/sql\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/);
  return m ? m[1] : null;
}

/** Mask JWTs, sbp_ tokens and any 40+ character token-looking run before a response body is printed. */
export function redactBody(s) {
  return s.replace(/(eyJ[A-Za-z0-9_\-.]{20,}|sbp_[A-Za-z0-9]+|[A-Za-z0-9_\-]{40,})/g, "<redacted>");
}

/** Throws unless the owner override flag is present. Called before any vault or network access. */
export function assertOwnerApproved(flags) {
  if (flags["owner-approved"] !== true) {
    throw new Error(
      "vault-fill refused: pass --owner-approved only when the owner asked for it in this session " +
        "(driving-browsers rule 2: the user logs in; vault fill is the owner's override)",
    );
  }
}

/**
 * Pick the single login item named exactly `name` from a bw-serve list response body
 * (`{ data: { data: [...] } }`). Errors carry counts only, never item contents.
 */
export function selectVaultLogin(body, name) {
  const items = (body?.data?.data ?? []).filter((i) => i.name === name && i.login);
  if (items.length !== 1) throw new Error(`expected 1 login item named "${name}", found ${items.length}`);
  const { username, password } = items[0].login;
  return { username: username ?? "", password: password ?? "" };
}

/** URL for the bw serve item search; the host is fixed to loopback. */
export function vaultSearchUrl(name, port = 8087) {
  return `http://127.0.0.1:${port}/list/object/items?search=${encodeURIComponent(name)}`;
}
