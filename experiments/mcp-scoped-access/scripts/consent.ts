/**
 * One consent for one member, captured on a localhost listener (G3).
 *
 *   bun scripts/consent.ts <owner|dev|readonly|readgrant> [--scope "<space list>"] [--org <slug>] [--no-store] [--timeout s]
 *
 * Prints the authorize URL; the member opens it in THEIR browser session, picks
 * projects on the consent screen and approves. The redirect lands on
 * http://localhost:54321/callback, the code is exchanged with PKCE and
 * client_secret_basic, and the refresh token goes into the local store under
 * PVLAB_MCPOA_<ROLE>_REFRESH. Only the grant's shape is printed (status, scope,
 * project_refs count, expires_in, response keys), never a token.
 *
 * A Read-only member requesting write scopes is expected to be BLOCKED at
 * consent (no redirect): pass --no-store, record what the consent screen said,
 * and let the listener time out (or Ctrl-C).
 */
import { randomBytes } from "node:crypto";
import { authorizeUrl, exchangeCode, loadStore, pkce, refreshKey, ROLES, setKeys, STORE, type Role } from "../lib/oauth.js";

const DEFAULT_SCOPE = "projects:read database:read database:write edge_functions:write secrets:read environment:write";

const args = process.argv.slice(2);
const role = args[0] as Role;
if (!ROLES.includes(role)) {
  console.error(`usage: bun scripts/consent.ts <${ROLES.join("|")}> [--scope "..."] [--org slug] [--no-store] [--timeout s]`);
  process.exit(2);
}
const opt = (k: string): string | undefined => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : undefined;
};
const scope = opt("--scope") ?? (role === "readgrant" ? "projects:read database:read" : DEFAULT_SCOPE);
const org = opt("--org") ?? process.env.PVLAB_ORG_PRO;
const noStore = args.includes("--no-store");
const timeoutS = Number(opt("--timeout") ?? 600);

const store = loadStore();
if (!store.PVLAB_MCPOA_CLIENT_ID || !store.PVLAB_MCPOA_CLIENT_SECRET) {
  console.error(`no PVLAB_MCPOA_CLIENT_ID / PVLAB_MCPOA_CLIENT_SECRET in ${STORE}`);
  console.error(`set them without printing: secretctl set dotenv:${STORE}#PVLAB_MCPOA_CLIENT_SECRET --from <src>`);
  process.exit(2);
}

const { verifier, challenge } = pkce();
const state = randomBytes(16).toString("hex");
const url = authorizeUrl({ clientId: store.PVLAB_MCPOA_CLIENT_ID, challenge, state, scope, org });

const done = new Promise<{ code?: string; error?: string; at: string }>((resolve) => {
  const server = Bun.serve({
    port: 54321,
    hostname: "127.0.0.1",
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname !== "/callback") return new Response("not found", { status: 404 });
      const at = new Date().toISOString();
      if (u.searchParams.get("state") !== state) resolve({ error: "state mismatch", at });
      else if (u.searchParams.get("error")) resolve({ error: `${u.searchParams.get("error")}: ${u.searchParams.get("error_description") ?? ""}`, at });
      else resolve({ code: u.searchParams.get("code") ?? undefined, at });
      setTimeout(() => server.stop(), 200);
      return new Response("Consent captured. You can close this tab.", { headers: { "content-type": "text/plain" } });
    },
  });
  setTimeout(() => {
    resolve({ error: `no redirect within ${timeoutS} s`, at: new Date().toISOString() });
    server.stop();
  }, timeoutS * 1000);
});

console.log(`role ${role}; scope "${scope}"${org ? "; organization_slug set" : ""}`);
console.log(`open as the ${role} member and approve:\n\n${url}\n`);
console.log(`listening on http://localhost:54321/callback (timeout ${timeoutS} s) ...`);

const cb = await done;
if (!cb.code) {
  console.log(`no code: ${cb.error} (at ${cb.at})`);
  process.exit(1);
}
const g = await exchangeCode(cb.code, verifier, store);
console.log(
  JSON.stringify(
    {
      redirect_at: cb.at,
      token_status: g.status,
      error: g.error ?? null,
      response_keys: g.keys,
      scope: g.scope ?? null,
      project_refs: g.projectRefs === undefined ? "absent" : g.projectRefs === null ? "null (all projects)" : `${g.projectRefs.length} project(s)`,
      expires_in: g.expiresIn ?? null,
      refresh_returned: !!g.refreshToken,
    },
    null,
    2,
  ),
);
if (g.refreshToken && !noStore) {
  setKeys({ [refreshKey(role)]: g.refreshToken });
  console.log(`stored ${refreshKey(role)} in ${STORE}`);
}
process.exit(g.accessToken ? 0 : 1);
