import { expect, test } from "bun:test";
import { redactIp } from "./project.mjs";

test("redactIp drops the caller's IPv4 from a GitHub rate-limit message", () => {
  const msg = "API rate limit exceeded for 203.0.113.7. (But here's the good news: Authenticated requests get a higher rate limit.)";
  expect(redactIp(msg)).toBe("API rate limit exceeded for <ip>. (But here's the good news: Authenticated requests get a higher rate limit.)");
  expect(redactIp("no sha")).toBe("no sha");
});
