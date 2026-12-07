import { describe, expect, test } from "bun:test";
import { blob, cfFacts, cfUnion, ipHit, sanitizeRow, searchFacts, type LRow } from "./ob09";

const row = (over: Partial<LRow> = {}): LRow => ({
  source: "edge_logs",
  id: "x",
  timestamp: "t",
  event_message: "GET | 200 | https://abcdef.supabase.co/rest/v1/t | curl/8",
  log_attributes: {
    "request.method": "GET",
    "request.path": "/rest/v1/t",
    "request.cf.city": "Somewhere",
    "request.cf.country": "SG",
    "request.cf.colo": "SIN",
    "request.cf.botManagement.ja4": "t13d",
    "request.headers.cf_connecting_ip": "104.30.1.2",
    "request.headers.user_agent": "curl/8",
    "request.sb.jwt.apikey.payload.role": "anon",
  },
  ...over,
});

describe("sanitizeRow", () => {
  test("geo, address and user agent values are recorded as lengths", () => {
    const s = sanitizeRow(row(), "abcdef") as { attrs: Record<string, string>; event_message: string };
    expect(s.attrs["request.cf.city"]).toBe("<len 9>");
    expect(s.attrs["request.headers.cf_connecting_ip"]).toBe("<len 10>");
    expect(s.attrs["request.headers.user_agent"]).toBe("<len 6>");
    expect(s.attrs["request.cf.colo"]).toBe("SIN");
    expect(s.attrs["request.method"]).toBe("GET");
  });
  test("project ref is redacted from a kept message", () => {
    const s = sanitizeRow(row(), "abcdef") as { event_message: string };
    expect(s.event_message).toContain("<ref>.supabase.co");
    expect(s.event_message).not.toContain("abcdef");
  });
  test("an auth_logs message is length only", () => {
    const s = sanitizeRow(row({ source: "auth_logs", event_message: '{"remote_addr":"1.2.3.4"}' }), "abcdef") as { event_message: string };
    expect(s.event_message).toBe("<len 25>");
  });
  test("uuids in a kept SQL attribute are redacted", () => {
    const r = row({ source: "postgres_logs", log_attributes: { "parsed.query": "-- user: scoped_pat:0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d" } });
    const s = sanitizeRow(r, "abcdef") as { attrs: Record<string, string> };
    expect(s.attrs["parsed.query"]).toContain("<uuid>");
  });
});

describe("ipHit", () => {
  test("whole address matches", () => expect(ipHit('{"ip":"104.30.1.2"}', "104.30.1.2")).toBe(true));
  test("prefix of a longer address does not", () => expect(ipHit("104.30.1.25", "104.30.1.2")).toBe(false));
  test("suffix of a longer address does not", () => expect(ipHit("9104.30.1.2", "104.30.1.2")).toBe(false));
  test("empty address never matches", () => expect(ipHit("anything", "")).toBe(false));
  test("ipv6 literal", () => expect(ipHit("a 2001:db8::1 b", "2001:db8::1")).toBe(true));
});

describe("cfFacts", () => {
  test("lists cf keys and the checklist flags", () => {
    const f = cfFacts(row().log_attributes);
    expect(f.cfKeys).toEqual(["botManagement.ja4", "city", "colo", "country"]);
    expect(f.checklist).toContain("city=1");
    expect(f.checklist).toContain("latitude=0");
    expect(f.checklist).toContain("botManagement.ja4=1");
    expect(f.requestHeaderKeys).toEqual(["cf_connecting_ip", "user_agent"]);
    expect(f.jwtKeys).toEqual(["apikey.payload.role"]);
  });
  test("checklist is case-insensitive on the key name", () => {
    expect(cfFacts({ "request.cf.postalcode": "x" }).checklist).toContain("postalCode=1");
  });
  test("union keeps a key present in one row only", () => {
    expect(cfUnion([{ "request.cf.city": "a" }, { "request.cf.latitude": "b", other: "c" }])).toEqual(["city", "latitude"]);
  });
});

describe("searchFacts", () => {
  const sent = "?email=eq.marker-1@example.com&select=id";
  test("exact retention", () => {
    const f = searchFacts(sent, "marker-1", { "request.search": sent, "request.url": `https://h/rest/v1/t${sent}` }, `GET | 200 | https://h/rest/v1/t${sent} | curl`);
    expect(f.equal).toBe(true);
    expect(f.tailKept).toBe(true);
    expect(f.markerInSearch && f.markerInUrl && f.markerInMessage).toBe(true);
  });
  test("a truncated search loses the tail", () => {
    const f = searchFacts(sent, "marker-1", { "request.search": sent.slice(0, 12) }, "GET | 200");
    expect(f.equal).toBe(false);
    expect(f.tailKept).toBe(false);
    expect(f.markerInSearch).toBe(false);
  });
  test("percent-encoded send, decoded log", () => {
    const f = searchFacts("?e=a%40b", "a@b", { "request.search": "?e=a@b" }, "");
    expect(f.equal).toBe(false);
    expect(f.equalDecoded).toBe(true);
    expect(f.markerInSearch).toBe(true);
  });
});

describe("blob", () => {
  test("contains the message and every attribute value", () => {
    const b = blob(row({ log_attributes: { "parsed.detail": "Key (email)=(m-1) already exists." } }));
    expect(b).toContain("m-1");
  });
});
