import { expect, test } from "bun:test";
import { classifyAws, classifyList, inCidr, ipToBig, type AwsRanges } from "./cidr";

test("IPv4 membership and prefix edges", () => {
  expect(inCidr("44.250.217.7", "44.224.0.0/11")).toBe(true);
  expect(inCidr("44.250.217.7", "44.224.0.0/16")).toBe(false);
  expect(inCidr("10.0.0.1", "10.0.0.1/32")).toBe(true);
  expect(inCidr("10.0.0.2", "10.0.0.1/32")).toBe(false);
  expect(inCidr("1.2.3.4", "0.0.0.0/0")).toBe(true);
});

test("IPv6 parsing: compression, full form, embedded IPv4", () => {
  expect(ipToBig("::1").n).toBe(1n);
  expect(ipToBig("2600:1f14:3b93:da03:0:244a:826b:57f9").n).toBe(ipToBig("2600:1f14:3b93:da03::244a:826b:57f9").n);
  expect(ipToBig("::ffff:1.2.3.4").n).toBe(0xffff01020304n);
  expect(inCidr("2600:1f14:3b93:da03:0:244a:826b:57f9", "2600:1f14::/34")).toBe(true);
  expect(inCidr("2600:1f14:3b93:da03:0:244a:826b:57f9", "2600:1f15::/32")).toBe(false);
});

test("a family mismatch never matches", () => {
  expect(inCidr("1.2.3.4", "2600::/16")).toBe(false);
  expect(inCidr("2600::1", "0.0.0.0/0")).toBe(false);
});

test("an address that is not an IP is an error, not a miss", () => {
  expect(() => ipToBig("example.com")).toThrow();
});

test("classifyAws returns every overlapping entry, region and service", () => {
  const r: AwsRanges = {
    syncToken: "1",
    createDate: "x",
    prefixes: [
      { ip_prefix: "44.224.0.0/11", region: "us-west-2", service: "AMAZON", network_border_group: "us-west-2" },
      { ip_prefix: "44.250.0.0/16", region: "us-west-2", service: "EC2", network_border_group: "us-west-2" },
      { ip_prefix: "3.0.0.0/15", region: "us-east-1", service: "AMAZON", network_border_group: "us-east-1" },
    ],
    ipv6_prefixes: [{ ipv6_prefix: "2600:1f14::/34", region: "us-west-2", service: "AMAZON", network_border_group: "us-west-2" }],
  };
  expect(classifyAws("44.250.217.7", r).map((m) => m.service).sort()).toEqual(["AMAZON", "EC2"]);
  expect(classifyAws("2600:1f14:3b93:da03:0:244a:826b:57f9", r)[0].region).toBe("us-west-2");
  expect(classifyAws("8.8.8.8", r)).toEqual([]);
});

test("classifyList finds a Cloudflare prefix", () => {
  expect(classifyList("104.18.38.10", ["103.21.244.0/22", "104.16.0.0/13"])).toBe("104.16.0.0/13");
  expect(classifyList("8.8.8.8", ["104.16.0.0/13"])).toBeNull();
});
