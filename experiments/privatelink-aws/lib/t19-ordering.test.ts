import { expect, test } from "bun:test";
import { liveAttachments, orderT19, type Sample } from "./t19-ordering";

const s = (t: number, share: string | null, endpoints: string[] | null, associations: string[] | null = []): Sample => ({ t, share, endpoints, associations });

test("liveAttachments drops deleted endpoints and keeps ones still deleting", () => {
  expect(liveAttachments(["available", "deleted", "deleting"])).toEqual(["available", "deleting"]);
  expect(liveAttachments([])).toEqual([]);
});

test("pass: the share leaves ACTIVE only after the last attachment is gone", () => {
  const v = orderT19([
    s(0, "ACTIVE", ["available"]),
    s(10, "ACTIVE", ["available"]),
    s(20, "ACTIVE", ["deleting"]),
    s(30, "ACTIVE", []),
    s(40, "None", []),
  ]);
  expect(v.status).toBe("pass");
  expect(v.measurements).toMatchObject({ share_active_with_attachment_s: 20, attachments_gone_after_s: 30, share_revoked_after_s: 40 });
  expect(v.detail).toContain("only after the last attachment was detached");
});

test("fail: the share leaves ACTIVE while an endpoint is still attached", () => {
  const v = orderT19([s(0, "ACTIVE", ["available"]), s(10, "None", ["available"])]);
  expect(v.status).toBe("fail");
  expect(v.detail).toContain("did NOT hold");
  expect(v.measurements.attachments_at_revoke).toBe("available");
});

test("a Lattice association still present counts as attached", () => {
  const v = orderT19([s(0, "ACTIVE", ["available"], ["ACTIVE"]), s(10, "ACTIVE", [], ["ACTIVE"]), s(20, "None", [], ["ACTIVE"])]);
  expect(v.status).toBe("fail");
});

test("an association count that could not be read does not block a pass", () => {
  const v = orderT19([s(0, "ACTIVE", ["available"], null), s(10, "ACTIVE", [], null), s(20, "None", [], null)]);
  expect(v.status).toBe("pass");
  expect(v.detail).toContain("not read");
});

test("info: detached but the account was never removed", () => {
  const v = orderT19([s(0, "ACTIVE", ["available"]), s(10, "ACTIVE", []), s(20, "ACTIVE", [])]);
  expect(v.status).toBe("info");
  expect(v.detail).toContain("not removed");
});

test("info: nothing happened inside the window", () => {
  const v = orderT19([s(0, "ACTIVE", ["available"]), s(10, "ACTIVE", ["available"])]);
  expect(v.status).toBe("info");
  expect(v.detail).toContain("no removal observed");
});

test("info: removal seen but no attached sample came before it", () => {
  const v = orderT19([s(0, "ACTIVE", []), s(10, "None", [])]);
  expect(v.status).toBe("info");
  expect(v.detail).toContain("ordering is not tested");
});

test("skip: the share was not ACTIVE at the start", () => {
  expect(orderT19([s(0, "None", ["available"]), s(10, "None", [])]).status).toBe("skip");
  expect(orderT19([]).status).toBe("skip");
});

test("failed reads are ignored, not read as a revocation or a detach", () => {
  const v = orderT19([
    s(0, "ACTIVE", ["available"]),
    s(10, null, null, null), // both calls failed
    s(20, "ACTIVE", null), // endpoint call failed: neither attached nor gone
    s(30, "ACTIVE", []),
    s(40, "None", []),
  ]);
  expect(v.status).toBe("pass");
  expect(v.measurements.attachments_gone_after_s).toBe(30);
});

test("info: endpoints unreadable at the sample where the share left ACTIVE", () => {
  const v = orderT19([s(0, "ACTIVE", ["available"]), s(10, "None", null)]);
  expect(v.status).toBe("info");
  expect(v.detail).toContain("could not be read");
});
