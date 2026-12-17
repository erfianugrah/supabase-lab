/**
 * MCP and Management API calls made AS a bearer (OAuth access token or scoped
 * PAT), recorded as a response class. Reuses the measurement client from
 * governed-starter-kit (both protocol shapes, caller-chosen capabilities).
 *
 * Response classes, matching the four-row table of the MCP scoped-access doc:
 *   ok          HTTP 200, result, isError false
 *   tool-error  HTTP 200, isError true (doc: missing scope / role / grant, live check)
 *   rpc-error   a JSON-RPC error object
 *   http-NNN    a non-2xx at the HTTP layer (doc: 403 at connect, or 403 +
 *               WWW-Authenticate insufficient_scope for step-up)
 */
import { McpClient, STATELESS, toolText, type ElicitHandler } from "../../governed-starter-kit/lib/mcp-client.js";
import { MCP, API, loadStore } from "./oauth.js";
import { req, scrub } from "./http.js";

export interface Obs {
  cls: string;
  http: number;
  text: string;
  wwwAuth: string;
  /** which project markers appear anywhere in the raw body */
  leaks: string;
}

export function markers(): { a: string; b: string } {
  const s = loadStore();
  return { a: s.PVLAB_MCPOA_MARKER_A ?? "", b: s.PVLAB_MCPOA_MARKER_B ?? "" };
}

function leakOf(raw: string): string {
  const m = markers();
  const out: string[] = [];
  if (m.a && raw.includes(m.a)) out.push("A");
  if (m.b && raw.includes(m.b)) out.push("B");
  return out.join("+") || "none";
}

export function mcpUrl(query = ""): string {
  return query ? `${MCP}?${query}` : MCP;
}

export function client(token: string, query = "", caps: Record<string, unknown> = {}, onServerRequest?: ElicitHandler): McpClient {
  return new McpClient({
    url: mcpUrl(query),
    headers: { Authorization: `Bearer ${token}`, "User-Agent": "pvlab-lw16/1.0" },
    capabilities: caps,
    protocolVersion: STATELESS,
    name: "pvlab-msa",
    onServerRequest,
  });
}

/** One tools/call on a fresh stateless client. Raw text is checked for markers before it is scrubbed. */
export async function tool(token: string, name: string, args: Record<string, unknown> = {}, query = ""): Promise<Obs> {
  const c = client(token, query);
  try {
    const r = await c.callTool(name, args, 90_000);
    const raw = toolText(r) + JSON.stringify(r.result?.structuredContent ?? "") + (r.error?.message ?? "");
    const cls = r.http >= 300 ? `http-${r.http}` : r.error ? "rpc-error" : r.result?.isError === true ? "tool-error" : "ok";
    return { cls, http: r.http, text: scrub(raw, 220), wwwAuth: "", leaks: leakOf(raw) };
  } catch (e) {
    return { cls: "throw", http: 0, text: scrub(String(e), 200), wwwAuth: "", leaks: "none" };
  }
}

/** tools/list names on a URL, or the HTTP/RPC failure. */
export async function toolNames(token: string, query = ""): Promise<{ http: number; names: string[]; err: string }> {
  const r = await client(token, query).listTools();
  const names = ((r.result?.tools ?? []) as { name: string }[]).map((t) => t.name).sort();
  return { http: r.http, names, err: r.error?.message ? scrub(r.error.message, 160) : "" };
}

/**
 * The connect step as a plain POST (legacy initialize), so the status and
 * WWW-Authenticate header are visible. The doc says project mode with an
 * out-of-grant project_ref answers 403 with no step-up challenge.
 */
export async function connect(token: string, query = ""): Promise<Obs> {
  const r = await req("POST", mcpUrl(query), {
    token,
    headers: { Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-11-25" },
    body: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "pvlab-msa", version: "0" } } },
  });
  return { cls: r.status < 300 ? "ok" : `http-${r.status}`, http: r.status, text: scrub(r.text, 200), wwwAuth: r.headers["www-authenticate"] ?? "", leaks: leakOf(r.text) };
}

/** Management API as the bearer. */
export async function mgmtAs(token: string, method: string, path: string, body?: unknown): Promise<Obs> {
  const r = await req(method, `${API}/v1${path}`, { token, body });
  return { cls: r.status < 300 ? "ok" : `http-${r.status}`, http: r.status, text: scrub(r.text, 200), wwwAuth: r.headers["www-authenticate"] ?? "", leaks: leakOf(r.text) };
}

export const fmt = (o: Obs): string => `${o.cls}${o.wwwAuth ? ` [www-authenticate: ${scrub(o.wwwAuth, 80)}]` : ""}${o.leaks !== "none" ? ` LEAK:${o.leaks}` : ""}`;

/** Count of project refs a list_projects answer contains, by A/B identity. */
export function refsSeen(text: string, a: string, b: string): string {
  return `${text.includes(a) ? "A" : ""}${text.includes(b) ? "B" : ""}` || "none";
}

/** list_projects raw (unscrubbed) text, needed to see which refs it names; never stored. */
export async function listProjectsRaw(token: string, query = ""): Promise<{ cls: string; raw: string }> {
  const r = await client(token, query).callTool("list_projects", {}, 60_000);
  const raw = toolText(r) + JSON.stringify(r.result?.structuredContent ?? "");
  return { cls: r.http >= 300 ? `http-${r.http}` : r.error ? "rpc-error" : r.result?.isError ? "tool-error" : "ok", raw };
}
