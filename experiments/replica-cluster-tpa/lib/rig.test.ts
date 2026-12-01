import { expect, test } from "bun:test";
import { runArgs, type Rig } from "./rig";

const rig: Rig = { workDir: "/w", routerDir: "", basePort: 38300 };

// The first local run (2026-12-01) started every node with /etc/postgrest.conf
// while the node dir was mounted at /etc/postgrest, so all nine PostgREST
// containers died with "openFile: does not exist". The config path PostgREST is
// given must sit inside the mount.
test("runArgs passes a config path inside the mounted node dir", () => {
  const args = runArgs(rig, "16.6", "a");
  const mount = args[args.indexOf("-v") + 1]!;
  const target = mount.split(":")[1]!;
  const conf = args[args.length - 1]!;
  expect(conf.startsWith(`${target}/`)).toBe(true);
  expect(conf).toBe("/etc/postgrest/postgrest.conf");
});
