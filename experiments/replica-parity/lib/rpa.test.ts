import { describe, expect, test } from "bun:test";
import {
  NODE_SPECIFIC,
  dataVolume,
  diffSettings,
  gib,
  gucColumns,
  longestStallS,
  parseFsMetrics,
  ratio,
  settingBytes,
  sourceDiffs,
  specBytes,
  type SettingRow,
} from "./rpa";

const row = (name: string, setting: string, unit = "", source = "default", sourcefile = "", context = "user"): SettingRow => ({ name, setting, unit, source, sourcefile, context });

describe("memory sizes", () => {
  test("pg_settings value and unit to bytes", () => {
    expect(settingBytes("13312", "kB")).toBe(13 * 1024 * 1024);
    expect(settingBytes("65536", "8kB")).toBe(512 * 1024 * 1024);
    expect(settingBytes("4", "MB")).toBe(4 * 1024 * 1024);
  });
  test("a time unit or a non-number is not a size", () => {
    expect(settingBytes("30000", "ms")).toBeNull();
    expect(settingBytes("on", "")).toBeNull();
    expect(settingBytes("x", "kB")).toBeNull();
  });
  test("what the config body takes", () => {
    expect(specBytes("13MB")).toBe(13 * 1024 ** 2);
    expect(specBytes("1GB")).toBe(1024 ** 3);
    expect(specBytes("1537MB")).toBe(1537 * 1024 ** 2);
    expect(specBytes("1.5GB")).toBeNull();
    expect(specBytes("lots")).toBeNull();
  });
  test("a requested value matches pg_settings' own spelling of it", () => {
    expect(specBytes("13MB")).toBe(settingBytes("13312", "kB"));
    expect(specBytes("97MB")).toBe(settingBytes("99328", "kB"));
  });
});

describe("diffSettings", () => {
  const primary = [row("work_mem", "13312", "kB", "configuration file", "/etc/postgresql-custom/x.conf"), row("random_page_cost", "1.1", "", "configuration file"), row("in_hot_standby", "off"), row("only_primary", "1")];
  const replica = [row("work_mem", "4096", "kB"), row("random_page_cost", "1.1", "", "default"), row("in_hot_standby", "on"), row("only_replica", "2")];
  const d = diffSettings(primary, replica);
  test("differing values and one-sided parameters are listed, same value is not", () => {
    expect(d.map((x) => x.name)).toEqual(["in_hot_standby", "only_primary", "only_replica", "work_mem"]);
  });
  test("node-specific parameters are flagged expected, the rest are not", () => {
    expect(d.find((x) => x.name === "in_hot_standby")?.expected).toBe(true);
    expect(d.find((x) => x.name === "work_mem")?.expected).toBe(false);
  });
  test("the source and sourcefile are in the rendered value", () => {
    expect(d.find((x) => x.name === "work_mem")?.primary).toBe("13312kB (configuration file: /etc/postgresql-custom/x.conf)");
    expect(d.find((x) => x.name === "work_mem")?.replica).toBe("4096kB (default)");
  });
  test("same value with a different source is not a value difference but is a source difference", () => {
    expect(d.some((x) => x.name === "random_page_cost")).toBe(false);
    expect(sourceDiffs(primary, replica).map((x) => x.name)).toEqual(["random_page_cost"]);
  });
  test("identical nodes give no differences", () => {
    expect(diffSettings(primary, primary)).toEqual([]);
  });
  test("the node-specific list does not swallow the sizing parameters", () => {
    for (const n of ["effective_cache_size", "work_mem", "random_page_cost", "shared_buffers", "maintenance_work_mem", "max_connections", "max_worker_processes"]) {
      expect(NODE_SPECIFIC.test(n)).toBe(false);
    }
  });
});

describe("gucColumns", () => {
  test("two columns per name, absent shown as absent", () => {
    expect(gucColumns([row("work_mem", "4096", "kB")], [], ["work_mem"])).toEqual({ work_mem_primary: "4096kB (default)", work_mem_replica: "absent" });
  });
});

describe("node_exporter filesystem", () => {
  const text = [
    "# TYPE node_filesystem_size_bytes gauge",
    'node_filesystem_avail_bytes{device="/dev/nvme0n1p2",device_error="",fstype="ext4",mountpoint="/"} 2.140909568e+09',
    'node_filesystem_avail_bytes{device="/dev/nvme1n1",device_error="",fstype="ext4",mountpoint="/data"} 8.044048384e+09',
    'node_filesystem_size_bytes{device="/dev/nvme0n1p2",device_error="",fstype="ext4",mountpoint="/"} 1.0461904896e+10',
    'node_filesystem_size_bytes{device="/dev/nvme1n1",device_error="",fstype="ext4",mountpoint="/data"} 8.416882688e+09',
    'node_filesystem_size_bytes{device="tmpfs",device_error="",fstype="tmpfs",mountpoint="/run"} 1.0e+09',
    'node_filesystem_free_bytes{device="/dev/nvme1n1",fstype="ext4",mountpoint="/data"} 9e+09',
  ].join("\n");
  const fs = parseFsMetrics(text);
  test("size and avail are joined per mountpoint, free_bytes is ignored", () => {
    expect(fs.find((s) => s.mount === "/data")).toEqual({ mount: "/data", fstype: "ext4", sizeBytes: 8.416882688e9, availBytes: 8.044048384e9 });
    expect(fs).toHaveLength(3);
  });
  test("the database volume is /data", () => {
    expect(dataVolume(fs)?.mount).toBe("/data");
  });
  test("without /data the largest real filesystem, never tmpfs", () => {
    expect(dataVolume(fs.filter((s) => s.mount !== "/data"))?.mount).toBe("/");
    expect(dataVolume(fs.filter((s) => s.fstype === "tmpfs"))).toBeUndefined();
  });
  test("no filesystem lines", () => {
    expect(parseFsMetrics("# nothing\nnode_time_seconds 1")).toEqual([]);
  });
});

describe("ratios", () => {
  test("two decimals, NaN without a denominator", () => {
    expect(ratio(10, 8)).toBe(1.25);
    expect(ratio(1, 3)).toBe(0.33);
    expect(Number.isNaN(ratio(1, 0))).toBe(true);
  });
  test("GiB", () => {
    expect(gib(8.416882688e9)).toBe(7.84);
  });
});

describe("longestStallS", () => {
  const pts = (xs: number[]) => xs.map((staleMs, i) => ({ t: i * 500, staleMs }));
  test("no point over the threshold is no stall", () => {
    expect(longestStallS(pts([10, 20, 30]), 2000, 500)).toBe(0);
  });
  test("the longest run counts the poll spacing, a later shorter run does not replace it", () => {
    // 4 polls over (1.5 s span + 0.5 s) then 1 poll over
    expect(longestStallS(pts([10, 3000, 3500, 4000, 4500, 10, 3000, 10]), 2000, 500)).toBe(2);
  });
  test("a run still open at the end is counted", () => {
    expect(longestStallS(pts([10, 3000, 3100]), 2000, 500)).toBe(1);
  });
});
