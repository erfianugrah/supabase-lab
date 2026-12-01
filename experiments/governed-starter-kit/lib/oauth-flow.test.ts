import { afterEach, describe, expect, test } from "bun:test";
import { discover } from "./oauth-flow";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const MCP = "https://p.example/functions/v1/mcp";
const PRM = "https://p.example/.well-known/oauth-protected-resource/functions/v1/mcp";
const AS = "https://p.example/auth/v1";
const AS_META = `${AS}/.well-known/oauth-authorization-server`;
const OIDC = `${AS}/.well-known/openid-configuration`;

/**
 * Stub the network the way the platform answers: the MCP block challenges with
 * a resource_metadata pointer, the resource metadata names the authorization
 * server, and the authorization-server metadata is 404 feature_disabled until
 * the OAuth server is switched on (#173: about 4 to 5 s after the auth-config
 * PATCH). `asAnswers` is the status each successive read of a metadata URL gets;
 * the last one repeats.
 */
function stubNetwork(asAnswers: Record<string, number[]>) {
  const reads: Record<string, number> = {};
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url === MCP) {
      return new Response("{}", { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${PRM}"` } });
    }
    if (url === PRM) return new Response(JSON.stringify({ resource: MCP, authorization_servers: [AS] }), { status: 200 });
    const seq = asAnswers[url];
    if (seq) {
      const n = reads[url] ?? 0;
      reads[url] = n + 1;
      const status = seq[Math.min(n, seq.length - 1)]!;
      return status === 200
        ? new Response(JSON.stringify({ registration_endpoint: `${AS}/oauth/clients/register` }), { status })
        : new Response(JSON.stringify({ code: 404, error_code: "feature_disabled" }), { status });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return reads;
}

describe("discover", () => {
  test("polls the authorization-server metadata until it answers 200", async () => {
    const reads = stubNetwork({ [AS_META]: [404, 404, 404, 200] });
    const d = await discover(MCP, { pollMs: 1, budgetMs: 2_000 });
    expect(d.asMetadataUrl).toBe(AS_META);
    expect(d.asMetadata?.registration_endpoint).toBe(`${AS}/oauth/clients/register`);
    expect(reads[AS_META]).toBe(4);
  });

  test("an answer on the first read is not polled again", async () => {
    const reads = stubNetwork({ [AS_META]: [200] });
    const d = await discover(MCP, { pollMs: 1, budgetMs: 2_000 });
    expect(d.asMetadataUrl).toBe(AS_META);
    expect(reads[AS_META]).toBe(1);
  });

  test("the OpenID configuration document counts as the answer", async () => {
    const reads = stubNetwork({ [AS_META]: [404], [OIDC]: [404, 200] });
    const d = await discover(MCP, { pollMs: 1, budgetMs: 2_000 });
    expect(d.asMetadataUrl).toBe(OIDC);
    expect(reads[AS_META]).toBe(2);
  });

  test("gives up after the budget and reports no metadata instead of hanging", async () => {
    const reads = stubNetwork({ [AS_META]: [404] });
    const t0 = performance.now();
    const d = await discover(MCP, { pollMs: 5, budgetMs: 60 });
    expect(d.asMetadataUrl).toBe("");
    expect(d.asMetadata).toBeUndefined();
    expect(reads[AS_META]).toBeGreaterThan(1);
    expect(performance.now() - t0).toBeLessThan(1_500);
  });

  test("a challenge without resource_metadata returns at once, with no polling", async () => {
    globalThis.fetch = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
    const d = await discover(MCP, { pollMs: 1, budgetMs: 2_000 });
    expect(d.challengeStatus).toBe(401);
    expect(d.asMetadataUrl).toBe("");
  });
});
