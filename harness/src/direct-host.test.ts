import { expect, test } from "bun:test";
import { directTarget } from "./direct-host";

const HOST = "db.example.supabase.co";

test("connects to the first AAAA literal and keeps the hostname for TLS SNI", async () => {
  const seen: string[] = [];
  const t = await directTarget(HOST, async (h) => {
    seen.push(h);
    return ["2001:db8::10", "2001:db8::11"];
  });
  expect(seen).toEqual([HOST]);
  expect(t.host).toBe("2001:db8::10");
  expect(t.ssl).toEqual({ rejectUnauthorized: false, servername: HOST });
});

test("falls back to the hostname when the AAAA lookup fails, so the connect error names the host", async () => {
  const t = await directTarget(HOST, async () => {
    throw Object.assign(new Error("queryAaaa ENOTFOUND"), { code: "ENOTFOUND" });
  });
  expect(t.host).toBe(HOST);
  expect(t.ssl.servername).toBe(HOST);
});

test("falls back to the hostname when the AAAA answer is empty", async () => {
  expect((await directTarget(HOST, async () => [])).host).toBe(HOST);
});
