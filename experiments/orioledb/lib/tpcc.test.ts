import { describe, expect, test } from "bun:test";
import { deviceIops, median, parseNode } from "./tpcc";

const L = (name: string, labels: string, v: number) => `${name}{service_type="db",${labels}} ${v}`;

const scrapeText = (idle: number, reads: number) =>
  [
    "# HELP node_cpu_seconds_total x",
    L("node_cpu_seconds_total", 'cpu="0",mode="idle"', idle),
    L("node_cpu_seconds_total", 'cpu="0",mode="iowait"', 2),
    L("node_cpu_seconds_total", 'cpu="0",mode="user"', 10),
    L("node_cpu_seconds_total", 'cpu="0",mode="system"', 5),
    L("node_cpu_seconds_total", 'cpu="0",mode="steal"', 7),
    L("node_cpu_seconds_total", 'cpu="1",mode="idle"', idle),
    L("node_cpu_seconds_total", 'cpu="1",mode="user"', 1),
    L("node_disk_reads_completed_total", 'device="nvme0n1"', 100),
    L("node_disk_reads_completed_total", 'device="nvme1n1"', reads),
    L("node_disk_writes_completed_total", 'device="nvme1n1"', 50),
    L("node_disk_reads_completed_total", 'device="loop0"', 999),
    "node_disk_read_bytes_total{device=\"nvme1n1\"} 4.096e+06",
    "node_disk_written_bytes_total{device=\"nvme1n1\"} 8192",
  ].join("\n");

describe("parseNode", () => {
  test("sums CPU modes, skips steal, sums real disks and keeps per-device counts", () => {
    const s = parseNode(scrapeText(100, 200), 0);
    expect(s.cpu_idle).toBe(200);
    expect(s.cpu_iowait).toBe(2);
    expect(s.cpu_busy).toBe(16);
    expect(s.disk_reads).toBe(300);
    expect(s.disk_writes).toBe(50);
    expect(s.disk_read_bytes).toBe(4096000);
    expect(s.disk_write_bytes).toBe(8192);
    expect(s.devices).toEqual({ nvme0n1: [100, 0], nvme1n1: [200, 50] });
  });

  test("deviceIops divides the per-device delta by the scrape interval", () => {
    const a = parseNode(scrapeText(100, 200), 0);
    const b = parseNode(scrapeText(110, 1200), 10_000);
    expect(deviceIops(a, b)).toBe("nvme0n1 0/0, nvme1n1 100/0");
    expect(deviceIops(b, a)).toBe("");
  });
});

describe("median", () => {
  test("odd, even, empty", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(-1);
  });
});
