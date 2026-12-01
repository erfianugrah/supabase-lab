/**
 * The local rung's rig: which PostgREST versions run, where, and how a node is
 * described to Docker. Pure builders only; the Docker calls are lib/docker.ts.
 *
 * Topology (plan: docs/plans/2026-10-02-replica-cluster-tpa.md):
 *
 *   node a: Postgres primary + PostgREST          (rc-pg-a)
 *   node b, c: Postgres physical standby + PostgREST  (rc-pg-b, rc-pg-c)
 *
 * One PostgREST container per (version, node), on the compose network
 * `rc_default`, published on 127.0.0.1. The versions straddle three changes in
 * the PostgREST CHANGELOG: a JWT cache arrived in 12.0.0, `kid` is validated
 * against the JWKS from 13.0.0 (a JWT without one is tried against each key),
 * and 12.2.9 fixed old tokens surviving a `jwt-secret` change in a config
 * reload. 11.2.0 is the oldest the plan names and 16.6 the release current on
 * 2026-12-01; both are published as linux/arm64 images, so nothing runs under
 * emulation, which the macOS release binaries could not offer (11.2.0 and
 * 12.2.3 ship macos-x64 only).
 */
import type { Ctx } from "../../../harness/src/types";

export const VERSIONS = ["11.2.0", "12.2.3", "16.6"] as const;
export type Version = (typeof VERSIONS)[number];
export const NODES = ["a", "b", "c"] as const;
export type NodeId = (typeof NODES)[number];

export const NETWORK = "rc_default";
export const JWKS_FILE = "jwks.json";

export interface Rig {
  /** Absolute directory for per-node config; gitignored (`work/`). */
  workDir: string;
  /** Checkout of the router Worker, or "" (RC03 then skips). */
  routerDir: string;
  /** First host port; every port below is an offset from it. */
  basePort: number;
}

export const pgContainer = (n: NodeId): string => `rc-pg-${n}`;
export const nodeContainer = (v: Version, n: NodeId): string => `rc-pgrst-${v.replace(/\./g, "-")}-${n}`;
export const nodeDir = (rig: Rig, v: Version, n: NodeId): string => `${rig.workDir}/${nodeContainer(v, n)}`;
/** PostgREST on the host: 11.2.0 -> base+0..2, 12.2.3 -> base+10..12, 16.6 -> base+20..22. */
export const nodePort = (rig: Rig, v: Version, n: NodeId): number => rig.basePort + VERSIONS.indexOf(v) * 10 + NODES.indexOf(n);
/** The in-process taps RC03 puts between the router and each node. */
export const tapPort = (rig: Rig, n: NodeId): number => rig.basePort + 100 + NODES.indexOf(n);
export const routerPort = (rig: Rig): number => rig.basePort + 200;
export const nodeUrl = (rig: Rig, v: Version, n: NodeId): string => `http://127.0.0.1:${nodePort(rig, v, n)}`;

/**
 * The config file a node starts with. `jwt-secret` is a file reference, so a
 * key change is a rewrite of jwks.json plus SIGUSR2: environment variables
 * cannot be changed on a running process (PostgREST v11 configuration docs,
 * "Configuration Reloading"). `db-channel-enabled` is off because a standby
 * cannot LISTEN, and off everywhere so the nodes differ in nothing else.
 */
export function postgrestConf(n: NodeId): string {
  return [
    `db-uri = "postgres://authenticator:authenticator@pg-${n}:5432/postgres"`,
    'db-schemas = "api"',
    'db-anon-role = "anon"',
    "db-channel-enabled = false",
    `jwt-secret = "@/etc/postgrest/${JWKS_FILE}"`,
    'server-host = "0.0.0.0"',
    "server-port = 3000",
    'log-level = "info"',
    "",
  ].join("\n");
}

/** `docker run` argv for one node; `dir` holds postgrest.conf and jwks.json and is mounted read-only. */
export function runArgs(rig: Rig, v: Version, n: NodeId): string[] {
  return [
    "docker", "run", "-d",
    "--name", nodeContainer(v, n),
    "--network", NETWORK,
    "-p", `127.0.0.1:${nodePort(rig, v, n)}:3000`,
    "-v", `${nodeDir(rig, v, n)}:/etc/postgrest:ro`,
    "--label", "rc=1",
    `postgrest/postgrest:v${v}`,
    "postgrest", "/etc/postgrest/postgrest.conf",
  ];
}

/** The rig an experiment run describes through its endpoints, or why there is none. */
export function rigOf(ctx: Ctx): { rig: Rig } | { skip: string } {
  const workDir = ctx.endpoints["work_dir"] ?? "";
  if (!workDir) return { skip: "PVLAB_ENDPOINT_WORK_DIR not set (run `make pg-up`, then `make probe`)" };
  if (!Bun.which("docker")) return { skip: "docker binary not found on PATH" };
  const basePort = Number(ctx.endpoints["base_port"] ?? 3300);
  return { rig: { workDir, routerDir: ctx.endpoints["router_dir"] ?? "", basePort: Number.isFinite(basePort) ? basePort : 3300 } };
}
