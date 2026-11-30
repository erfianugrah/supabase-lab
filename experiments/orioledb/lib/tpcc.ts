/**
 * Pure helpers for OR12: the median, and the node counters read from a
 * project's Prometheus endpoint (`/customer/v1/privileged/metrics`), summed
 * over CPUs and over disk devices other than ram, loop and device-mapper.
 */
export const median = (xs: number[]): number => {
  if (!xs.length) return -1;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** Node counters from the project's Prometheus endpoint, summed over CPUs and disk devices. */
export interface NodeScrape {
  t: number;
  cpu_busy: number;
  cpu_idle: number;
  cpu_iowait: number;
  disk_reads: number;
  disk_writes: number;
  disk_read_bytes: number;
  disk_write_bytes: number;
  /** Per device: [reads completed, writes completed]. */
  devices: Record<string, [number, number]>;
}

export function parseNode(text: string, t = Date.now()): NodeScrape {
  const s: NodeScrape = { t, cpu_busy: 0, cpu_idle: 0, cpu_iowait: 0, disk_reads: 0, disk_writes: 0, disk_read_bytes: 0, disk_write_bytes: 0, devices: {} };
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const name = line.split(/[{ ]/)[0] ?? "";
    const v = Number(line.slice(line.lastIndexOf(" ") + 1));
    if (!Number.isFinite(v)) continue;
    if (name === "node_cpu_seconds_total") {
      if (line.includes('mode="idle"')) s.cpu_idle += v;
      else if (line.includes('mode="iowait"')) s.cpu_iowait += v;
      else if (!line.includes('mode="steal"') && !line.includes('mode="guest')) s.cpu_busy += v;
    } else if (name.startsWith("node_disk_") && !/device="(ram|loop|dm-)/.test(line)) {
      const dev = /device="([^"]+)"/.exec(line)?.[1] ?? "?";
      const d = (s.devices[dev] ??= [0, 0]);
      if (name === "node_disk_reads_completed_total") {
        s.disk_reads += v;
        d[0] += v;
      } else if (name === "node_disk_writes_completed_total") {
        s.disk_writes += v;
        d[1] += v;
      }
      else if (name === "node_disk_read_bytes_total") s.disk_read_bytes += v;
      else if (name === "node_disk_written_bytes_total") s.disk_write_bytes += v;
    }
  }
  return s;
}


/** Per-device read/write IOPS between two scrapes, as `dev r/w` pairs. */
export function deviceIops(a: NodeScrape, b: NodeScrape): string {
  const dt = (b.t - a.t) / 1000;
  if (dt <= 0) return "";
  return Object.keys(b.devices)
    .sort()
    .map((k) => {
      const [r0, w0] = a.devices[k] ?? [0, 0];
      const [r1, w1] = b.devices[k]!;
      return `${k} ${Math.round((r1 - r0) / dt)}/${Math.round((w1 - w0) / dt)}`;
    })
    .join(", ");
}
